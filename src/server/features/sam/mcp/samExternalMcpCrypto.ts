import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { z } from "zod";
import type { ExternalMcpAuthType } from "@/shared/samExternalMcp";
import {
  decryptCredentialMap,
  resolveCredentialEncryptionKey,
} from "@/server/features/ai/credentialCrypto";
import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import { ExternalMcpClientError } from "./samExternalMcpClient";

const keyDomain = ":sam-mcp-credentials-v1";
const forbiddenHeaders = new Set([
  "accept",
  "accept-encoding",
  "authorization",
  "cache-control",
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "cookie",
  "cookie2",
  "expect",
  "host",
  "keep-alive",
  "last-event-id",
  "origin",
  "referer",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "user-agent",
  "via",
  "forwarded",
  "x-real-ip",
  "x-host",
  "x-rewrite-url",
  "x-http-method",
  "x-http-method-override",
  "x-method-override",
]);

export function validateExternalMcpApiKeyHeaderName(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[a-z\d][a-z\d-]{0,79}$/i.test(value) ||
    forbiddenHeaders.has(value.toLowerCase()) ||
    /^(?:proxy|sec|cf|mcp|access-control-request|x-forwarded|x-original|x-envoy)-/i.test(
      value,
    )
  ) {
    throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
  }
  return value.toLowerCase();
}

const headerValue = z
  .string()
  .max(4000)
  .regex(/^[!-~](?:[ -~]*[!-~])?$/);
const basicPart = z
  .string()
  .min(1)
  .max(4000)
  .refine(
    (value) =>
      value.trim().length > 0 &&
      !Array.from(value).some(
        (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
      ),
  );
const credentialSchema = z.discriminatedUnion("authKind", [
  z.strictObject({
    authKind: z.literal("bearer"),
    token: headerValue.regex(/^\S+$/),
  }),
  z.strictObject({
    authKind: z.literal("api_key_header"),
    headerName: z.string(),
    apiKey: headerValue,
  }),
  z.strictObject({
    authKind: z.literal("basic_app_password"),
    username: basicPart.refine((value) => !value.includes(":")),
    appPassword: basicPart,
  }),
]);

export type ExternalMcpCredentialInput = z.infer<typeof credentialSchema>;
export type EncryptedExternalMcpCredential = {
  keyId: string;
  ciphertext: string;
};
export type ExternalMcpActiveCredential = EncryptedExternalMcpCredential & {
  revokedAt: string | null;
};
export type ExternalMcpCredentialAuth = {
  authKind: ExternalMcpAuthType;
  headerName?: string | null;
};
export type OriginBoundExternalMcpAuth = ExternalMcpCredentialAuth & {
  expectedOrigin: string;
  targetUrl: string;
  activeCredential?: ExternalMcpActiveCredential | null;
};

async function keyIdFor(key: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key),
  );
  return (
    "v1:" +
    Array.from(new Uint8Array(digest, 0, 4), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("")
  );
}

async function resolveKey(): Promise<string> {
  const secret =
    (await getOptionalEnvValue("SAM_MCP_CREDENTIALS_ENCRYPTION_KEY")) ??
    (await getOptionalEnvValue("AI_CREDENTIALS_ENCRYPTION_KEY")) ??
    (await getOptionalEnvValue("BETTER_AUTH_SECRET"));
  if (!secret) throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
  return secret + keyDomain;
}

function parseCredential(value: unknown): ExternalMcpCredentialInput {
  const parsed = credentialSchema.safeParse(value);
  if (!parsed.success)
    throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
  const payload = parsed.data;
  if (payload.authKind === "api_key_header") {
    return {
      ...payload,
      headerName: validateExternalMcpApiKeyHeaderName(payload.headerName),
    };
  }
  return payload;
}

function matchCredential(
  payload: ExternalMcpCredentialInput,
  config: ExternalMcpCredentialAuth,
): ExternalMcpCredentialInput {
  if (
    payload.authKind !== config.authKind ||
    (payload.authKind === "api_key_header" &&
      payload.headerName !==
        validateExternalMcpApiKeyHeaderName(config.headerName))
  ) {
    throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
  }
  return payload;
}

export async function encryptExternalMcpCredential(
  value: ExternalMcpCredentialInput,
  config: ExternalMcpCredentialAuth = value,
): Promise<EncryptedExternalMcpCredential> {
  const payload = matchCredential(parseCredential(value), config);
  try {
    const key = await resolveKey();
    return {
      keyId: await keyIdFor(key),
      ciphertext: await symmetricEncrypt({
        key,
        data: JSON.stringify(payload),
      }),
    };
  } catch {
    throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
  }
}

export async function resolveOriginBoundAuthHeaders(
  input: OriginBoundExternalMcpAuth,
): Promise<Record<string, string>> {
  try {
    const url = new URL(input.targetUrl);
    if (
      url.origin !== input.expectedOrigin ||
      url.protocol !== "https:" ||
      url.username ||
      url.password
    ) {
      throw new ExternalMcpClientError("EGRESS_BLOCKED");
    }
  } catch {
    throw new ExternalMcpClientError("EGRESS_BLOCKED");
  }

  if (input.authKind === "none") return {};
  const credential = input.activeCredential;
  if (!credential || credential.revokedAt !== null) {
    throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
  }

  try {
    const key = await resolveKey();
    if (credential.keyId !== (await keyIdFor(key))) {
      throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
    }
    const plaintext = await symmetricDecrypt({
      key,
      data: credential.ciphertext,
    });
    const payload = matchCredential(
      parseCredential(JSON.parse(plaintext)),
      input,
    );
    if (payload.authKind === "bearer")
      return { authorization: `Bearer ${payload.token}` };
    if (payload.authKind === "api_key_header")
      return { [payload.headerName]: payload.apiKey };
    const bytes = new TextEncoder().encode(
      `${payload.username}:${payload.appPassword}`,
    );
    const basic = btoa(
      Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""),
    );
    return { authorization: `Basic ${basic}` };
  } catch {
    throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
  }
}

export async function getLegacyExternalMcpCredentialKeyId(): Promise<
  string | null
> {
  const key = await resolveCredentialEncryptionKey();
  return key ? keyIdFor(key) : null;
}

export async function inspectLegacyKvCredential(ciphertext?: string | null) {
  if (ciphertext == null) return "none";
  const map = await decryptCredentialMap(ciphertext);
  return map?.external_mcp ? "present" : "unreadable";
}

export async function reencryptLegacyExternalMcpCredential(
  ciphertext: string | null,
  config: ExternalMcpCredentialAuth,
): Promise<EncryptedExternalMcpCredential> {
  const secret = (await decryptCredentialMap(ciphertext))?.external_mcp;
  if (!secret) throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
  if (config.authKind === "bearer") {
    return encryptExternalMcpCredential(
      { authKind: "bearer", token: secret },
      config,
    );
  }
  if (config.authKind === "api_key_header") {
    const headerName = validateExternalMcpApiKeyHeaderName(config.headerName);
    return encryptExternalMcpCredential(
      { authKind: "api_key_header", headerName, apiKey: secret },
      config,
    );
  }
  if (config.authKind === "basic_app_password") {
    const separator = secret.indexOf(":");
    if (separator > 0) {
      return encryptExternalMcpCredential(
        {
          authKind: "basic_app_password",
          username: secret.slice(0, separator),
          appPassword: secret.slice(separator + 1),
        },
        config,
      );
    }
  }
  throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
}

const mask = "[REDACTED]";
const secretField =
  /(?:authorization|cookie|password|secret|token|apikey|credential|ciphertext|username|privatekey|sessionid)/i;
const personalField =
  /^(?:(?:user|customer|contact|author)?(?:email(?:address)?|phone(?:number)?|fullname|firstname|lastname)|(?:street|billing|shipping|postal)address|ssn|socialsecuritynumber|birthdate|dateofbirth)$/i;

export function redactExternalMcpSecrets(
  value: unknown,
  knownSecrets: readonly string[] = [],
  options?: { redactPersonalData: true },
): unknown {
  const secrets = knownSecrets
    .filter(Boolean)
    .toSorted((a, b) => b.length - a.length);
  const seen = new WeakSet<object>();

  function redact(item: unknown): unknown {
    if (typeof item === "string") {
      let sanitized = item
        .replace(/\b(Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]+/gi, `$1 ${mask}`)
        .replace(
          /(\b[\w-]*(?:token|api[_-]?key|app[_-]?password|password|secret|credential|ciphertext)\b["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;}]+)/gi,
          `$1${mask}`,
        )
        .replace(/(https?:\/\/)[^\s/@]+@/gi, `$1${mask}@`);
      if (options?.redactPersonalData) {
        sanitized = sanitized
          .replace(/[A-Z\d._%+-]+@[A-Z\d.-]+\.[A-Z]{2,}/gi, mask)
          .replace(
            /\b\d{3}-\d{2}-\d{4}\b|(?:\+\d{1,3}[ .-]?)?(?:\(\d{3}\)|\b\d{3})[ .-]\d{3}[ .-]\d{4}\b/g,
            mask,
          );
      }
      return secrets.reduce(
        (text, secret) => text.replaceAll(secret, () => mask),
        sanitized,
      );
    }
    if (!item || typeof item !== "object") return item;
    if (seen.has(item)) return "[Circular]";
    seen.add(item);
    if (item instanceof Headers)
      return redact(Object.fromEntries(item.entries()));
    if (item instanceof Error)
      return { name: redact(item.name), message: redact(item.message) };
    if (Array.isArray(item)) return item.map(redact);
    return Object.fromEntries(
      Object.entries(item).map(([key, entry]) => {
        const normalized = key.replaceAll(/[^a-z\d]/gi, "");
        return [
          redact(key),
          (secretField.test(normalized) &&
            !(normalized === "haspassword" && typeof entry === "boolean")) ||
          (options?.redactPersonalData && personalField.test(normalized))
            ? mask
            : redact(entry),
        ];
      }),
    );
  }

  return redact(value);
}
