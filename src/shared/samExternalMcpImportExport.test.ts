import { describe, expect, it } from "vitest";
import {
  deriveExternalMcpHealthState,
  exportRedactedMcpJsonConfig,
  parseStandardMcpJsonConfig,
  redactSensitiveText,
} from "./samExternalMcpImportExport";

describe("samExternalMcpImportExport", () => {
  it("imports valid HTTPS mcpServers entries, auto-detects WordPress, and strips secrets", () => {
    const raw = JSON.stringify({
      mcpServers: {
        docs: {
          type: "streamable_http",
          url: "https://mcp.example.com/mcp",
          headers: { Authorization: "Bearer super-secret-token-12345" },
        },
        wpRead: {
          url: "https://blog.example.com/wp-json/openseo-mcp/v1/mcp",
          headers: { Authorization: "Basic dXNlcjpwYXNzMTIzNDU2" },
        },
        sseServer: {
          type: "sse",
          url: "https://sse.example.com/events",
          headers: { "X-API-Key": "sk-live-secret-key" },
        },
      },
    });
    const result = parseStandardMcpJsonConfig(raw);
    expect(result.ok).toBe(true);
    expect(result.rejected).toHaveLength(0);
    expect(result.candidates).toHaveLength(3);
    expect(result.candidates[0]).toMatchObject({
      name: "docs",
      kind: "generic_mcp",
      transport: "streamable_http",
      authKind: "bearer",
      secretsStripped: true,
      needsCredentials: true,
    });
    expect(result.candidates[1]).toMatchObject({
      name: "wpRead",
      kind: "wordpress",
      authKind: "basic_app_password",
      secretsStripped: true,
      needsCredentials: true,
    });
    expect(result.candidates[2]).toMatchObject({
      name: "sseServer",
      transport: "sse",
      authKind: "api_key_header",
      headerName: "X-API-Key",
      secretsStripped: true,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("super-secret-token-12345");
    expect(serialized).not.toContain("dXNlcjpwYXNzMTIzNDU2");
    expect(serialized).not.toContain("sk-live-secret-key");
  });

  it("explicitly rejects stdio, command/args, websocket, and non-HTTPS entries", () => {
    const raw = JSON.stringify({
      mcpServers: {
        localNpx: { command: "npx", args: ["-y", "evil-mcp"] },
        stdioTyped: { type: "stdio", url: "https://mcp.example.com/mcp" },
        wsServer: { url: "wss://mcp.example.com/ws" },
        insecureHttp: { url: "http://mcp.example.com/mcp" },
        valid: { url: "https://safe.example.com/mcp" },
      },
    });
    const result = parseStandardMcpJsonConfig(raw);
    expect(result.ok).toBe(true);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].name).toBe("valid");
    expect(result.rejected.map((r) => [r.key, r.reasonCode])).toEqual([
      ["localNpx", "UNSUPPORTED_TRANSPORT"],
      ["stdioTyped", "UNSUPPORTED_TRANSPORT"],
      ["wsServer", "UNSUPPORTED_TRANSPORT"],
      ["insecureHttp", "HTTPS_REQUIRED"],
    ]);
  });

  it("exports standard JSON with all credentials replaced by <REDACTED>", () => {
    const exported = exportRedactedMcpJsonConfig([
      {
        name: "Site A",
        kind: "wordpress",
        endpointUrl: "https://site-a.example.com/wp-json/openseo-mcp/v1/mcp",
        transport: "streamable_http",
        authKind: "basic_app_password",
        headerName: null,
        costClass: "free",
        maxTimeoutMs: 20_000,
      },
      {
        name: "Custom API",
        kind: "generic_mcp",
        endpointUrl: "https://api.example.com/mcp",
        transport: "sse",
        authKind: "api_key_header",
        headerName: "X-Custom-Key",
        costClass: "configured_quota",
        maxTimeoutMs: 15_000,
      },
    ]);
    const parsed = JSON.parse(exported) as {
      _redacted: boolean;
      mcpServers: Record<string, { headers?: Record<string, string> }>;
    };
    expect(parsed._redacted).toBe(true);
    expect(parsed.mcpServers["Site A"].headers?.Authorization).toBe(
      "Basic <REDACTED>",
    );
    expect(parsed.mcpServers["Custom API"].headers?.["X-Custom-Key"]).toBe(
      "<REDACTED>",
    );
  });

  it("derives truthful health states without false connected states", () => {
    expect(
      deriveExternalMcpHealthState(
        {
          status: "disabled",
          healthStatus: "unknown",
          healthCode: null,
          lastCheckedAt: null,
          lastSuccessAt: null,
        },
        false,
      ),
    ).toBe("configured");
    expect(
      deriveExternalMcpHealthState(
        {
          status: "active",
          healthStatus: "ok",
          healthCode: null,
          lastCheckedAt: "2027-01-02T00:00:00Z",
          lastSuccessAt: "2027-01-02T00:00:00Z",
        },
        false,
      ),
    ).toBe("degraded");
    expect(
      deriveExternalMcpHealthState(
        {
          status: "active",
          healthStatus: "ok",
          healthCode: null,
          lastCheckedAt: "2027-01-02T00:00:00Z",
          lastSuccessAt: "2027-01-02T00:00:00Z",
        },
        true,
      ),
    ).toBe("connected");
    expect(
      deriveExternalMcpHealthState(
        {
          status: "active",
          healthStatus: "error",
          healthCode: "AUTHENTICATION_FAILED",
          lastCheckedAt: "2027-01-02T00:00:00Z",
          lastSuccessAt: null,
        },
        true,
      ),
    ).toBe("unauthorized");
    expect(
      deriveExternalMcpHealthState(
        {
          status: "active",
          healthStatus: "error",
          healthCode: "TOOL_TIMEOUT",
          lastCheckedAt: "2027-01-02T00:00:00Z",
          lastSuccessAt: null,
        },
        true,
      ),
    ).toBe("unreachable");
    expect(
      deriveExternalMcpHealthState(
        {
          status: "disconnected",
          healthStatus: "unknown",
          healthCode: null,
          lastCheckedAt: null,
          lastSuccessAt: null,
        },
        true,
      ),
    ).toBe("disconnected");
  });

  it("redacts sensitive bearer/token/password patterns in freeform text", () => {
    const out = redactSensitiveText(
      "Authorization: Bearer abcdef1234567890 api_key=sk-secret9999 password: 'mysecret!'",
    );
    expect(out).not.toContain("abcdef1234567890");
    expect(out).not.toContain("sk-secret9999");
    expect(out).not.toContain("mysecret!");
    expect(out).toContain("<REDACTED>");
  });
});
