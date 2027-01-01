import { symmetricEncrypt } from "better-auth/crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptCredentialMap } from "@/server/features/ai/credentialCrypto";
import {
  encryptExternalMcpCredential,
  getLegacyExternalMcpCredentialKeyId,
  inspectLegacyKvCredential,
  redactExternalMcpSecrets,
  reencryptLegacyExternalMcpCredential,
  resolveOriginBoundAuthHeaders,
  type ExternalMcpCredentialInput,
} from "./samExternalMcpCrypto";

const deploymentKey = "fixture-mcp-key-1";
const endpoint = {
  expectedOrigin: "https://mcp.example",
  targetUrl: "https://mcp.example/mcp",
};
const bearer = { authKind: "bearer", token: "fixture-token" } as const;

describe("SAM external MCP credential encryption", () => {
  beforeEach(() => {
    vi.stubEnv("SAM_MCP_CREDENTIALS_ENCRYPTION_KEY", deploymentKey);
    vi.stubEnv("AI_CREDENTIALS_ENCRYPTION_KEY", "fixture-ai-key");
    vi.stubEnv("BETTER_AUTH_SECRET", "fixture-auth-key");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    [bearer, { authorization: "Bearer fixture-token" }],
    [
      {
        authKind: "api_key_header",
        headerName: "X-Api-Key",
        apiKey: "fixture-api-key",
      },
      { "x-api-key": "fixture-api-key" },
    ],
    [
      {
        authKind: "basic_app_password",
        username: "tést",
        appPassword: "word press:fixture",
      },
      {
        authorization: `Basic ${Buffer.from("tést:word press:fixture").toString("base64")}`,
      },
    ],
  ] satisfies [ExternalMcpCredentialInput, Record<string, string>][])(
    "round-trips $authKind",
    async (config, headers) => {
      const encrypted = await encryptExternalMcpCredential(config);
      expect(encrypted.keyId).toMatch(/^v1:[a-f\d]{8}$/);
      await expect(
        resolveOriginBoundAuthHeaders({
          ...endpoint,
          ...config,
          activeCredential: { ...encrypted, revokedAt: null },
        }),
      ).resolves.toEqual(headers);
    },
  );

  it("uses the preferred key, tracks fallback keys, and separates legacy encryption", async () => {
    const first = await encryptExternalMcpCredential(bearer);
    const second = await encryptExternalMcpCredential(bearer);
    expect(second.keyId).toBe(first.keyId);
    expect(second.ciphertext).not.toBe(first.ciphertext);
    const legacy = await encryptCredentialMap({ external_mcp: bearer.token });
    expect(await inspectLegacyKvCredential(legacy)).toBe("present");
    expect(await inspectLegacyKvCredential(first.ciphertext)).toBe(
      "unreadable",
    );
    expect(await inspectLegacyKvCredential(null)).toBe("none");
    vi.stubEnv("SAM_MCP_CREDENTIALS_ENCRYPTION_KEY", "");
    const aiFallback = await encryptExternalMcpCredential(bearer);
    expect(aiFallback.keyId).not.toBe(first.keyId);
    expect(aiFallback.keyId).not.toBe(
      await getLegacyExternalMcpCredentialKeyId(),
    );
    expect(
      (await reencryptLegacyExternalMcpCredential(legacy, bearer)).keyId,
    ).toBe(aiFallback.keyId);
    vi.stubEnv("AI_CREDENTIALS_ENCRYPTION_KEY", "");
    expect((await encryptExternalMcpCredential(bearer)).keyId).not.toBe(
      aiFallback.keyId,
    );
  });

  it("fails closed for missing, revoked, corrupted, mismatched, or malformed credentials", async () => {
    const encrypted = await encryptExternalMcpCredential(bearer);
    const wrongShape = await symmetricEncrypt({
      key: deploymentKey + ":sam-mcp-credentials-v1",
      data: JSON.stringify({ authKind: "bearer", token: 123 }),
    });
    for (const credential of [
      null,
      { ...encrypted, revokedAt: "yesterday" },
      { ...encrypted, ciphertext: "corrupted", revokedAt: null },
      { ...encrypted, ciphertext: wrongShape, revokedAt: null },
      { ...encrypted, keyId: "v1:deadbeef", revokedAt: null },
    ]) {
      await expect(
        resolveOriginBoundAuthHeaders({
          ...endpoint,
          authKind: "bearer",
          activeCredential: credential,
        }),
      ).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    }
    const input = {
      ...endpoint,
      authKind: "bearer" as const,
      activeCredential: { ...encrypted, revokedAt: null },
    };
    vi.stubEnv("SAM_MCP_CREDENTIALS_ENCRYPTION_KEY", "wrong-key");
    await expect(resolveOriginBoundAuthHeaders(input)).rejects.toMatchObject({
      code: "AUTHENTICATION_FAILED",
    });
    for (const key of [
      "SAM_MCP_CREDENTIALS_ENCRYPTION_KEY",
      "AI_CREDENTIALS_ENCRYPTION_KEY",
      "BETTER_AUTH_SECRET",
    ]) {
      vi.stubEnv(key, "");
    }
    await expect(resolveOriginBoundAuthHeaders(input)).rejects.toMatchObject({
      code: "AUTHENTICATION_FAILED",
    });
    await expect(encryptExternalMcpCredential(bearer)).rejects.toMatchObject({
      code: "AUTHENTICATION_FAILED",
    });
    await expect(
      resolveOriginBoundAuthHeaders({ ...endpoint, authKind: "none" }),
    ).resolves.toEqual({});
  });

  it("rejects an origin mismatch before inspecting credentials", async () => {
    for (const targetUrl of [
      "https://other.example/mcp",
      "https://mcp.example:8443/mcp",
      "invalid",
      "https://user@mcp.example/",
    ]) {
      await expect(
        resolveOriginBoundAuthHeaders({
          ...endpoint,
          targetUrl,
          authKind: "bearer",
        }),
      ).rejects.toMatchObject({ code: "EGRESS_BLOCKED" });
    }
  });

  it("rejects privileged headers, header injection, and mismatched API key configuration", async () => {
    for (const headerName of [
      "Host",
      "Content-Length",
      "Transfer-Encoding",
      "Connection",
      "Upgrade",
      "Cookie",
      "Set-Cookie",
      "Origin",
      "Referer",
      "Proxy-Authorization",
      "X-Forwarded-Host",
      "Mcp-Session-Id",
      "x-key\n",
    ]) {
      await expect(
        encryptExternalMcpCredential({
          authKind: "api_key_header",
          headerName,
          apiKey: "fixture",
        }),
      ).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    }
    const encrypted = await encryptExternalMcpCredential({
      authKind: "api_key_header",
      headerName: "x-safe",
      apiKey: "fixture",
    });
    await expect(
      resolveOriginBoundAuthHeaders({
        ...endpoint,
        authKind: "api_key_header",
        headerName: "x-other",
        activeCredential: { ...encrypted, revokedAt: null },
      }),
    ).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
  });

  it("redacts credentials from text, nested objects, errors, and header values", () => {
    const diagnostic = {
      status: "failed",
      children: [
        {
          appPassword: "secret-app-password",
          authorization: "Basic hidden-basic",
          token: "hidden-token",
        },
        new Error("Bearer hidden-bearer and known-api-value"),
        new Headers({ "X-Api-Key": "hidden-api-key" }),
        "https://mcp.example/?access_token=hidden-query and Basic aGVsbG8=",
        "authorization: Bearer fixture-token",
      ],
    };
    const redacted = redactExternalMcpSecrets(diagnostic, [
      "known-api-value",
      "fixture-token",
    ]);
    expect(redacted).toMatchObject({ status: "failed" });
    expect(JSON.stringify(redacted)).not.toMatch(
      /hidden-|known-api-value|aGVsbG8=|fixture-token/,
    );
  });
});
