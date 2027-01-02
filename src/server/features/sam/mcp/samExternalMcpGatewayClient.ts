import {
  ExternalMcpEgressError,
  type ExternalMcpEgressEnv,
} from "./samExternalMcpEgress";

export type ExternalMcpGatewayEnv = ExternalMcpEgressEnv & {
  SAM_MCP_GATEWAY_URL?: string;
  SAM_MCP_GATEWAY_TOKEN?: string;
  SAM_MCP_GATEWAY_CALLER?: string;
  AUTH_MODE?: string;
  NODE_ENV?: string;
};

export type ExternalMcpGatewayConfig = {
  gatewayUrl: string;
  token: string;
  caller: string;
  fetch?: typeof fetch;
  maxResponseBytes?: number;
};

const STANDARD_FORWARD_HEADERS = new Set([
  "accept",
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
  "authorization",
]);

const ALLOWED_RESPONSE_HEADERS = [
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
  "cache-control",
] as const;

const GATEWAY_ERROR_MAP: Record<
  string,
  | "REDIRECT_BLOCKED"
  | "TLS_ERROR"
  | "RESPONSE_TOO_LARGE"
  | "REQUEST_TIMEOUT"
  | "INVALID_ENDPOINT"
  | "EGRESS_BLOCKED"
> = {
  REDIRECT_BLOCKED: "REDIRECT_BLOCKED",
  TLS_ERROR: "TLS_ERROR",
  RESPONSE_TOO_LARGE: "RESPONSE_TOO_LARGE",
  CONNECT_TIMEOUT: "REQUEST_TIMEOUT",
  IDLE_TIMEOUT: "REQUEST_TIMEOUT",
  TOTAL_TIMEOUT: "REQUEST_TIMEOUT",
  INVALID_ENDPOINT: "INVALID_ENDPOINT",
  EGRESS_BLOCKED: "EGRESS_BLOCKED",
  AUTHENTICATION_FAILED: "EGRESS_BLOCKED",
  PERMISSION_DENIED: "EGRESS_BLOCKED",
  GATEWAY_DISABLED: "EGRESS_BLOCKED",
  CONCURRENCY_LIMIT: "EGRESS_BLOCKED",
  REQUEST_TOO_LARGE: "EGRESS_BLOCKED",
  METHOD_NOT_ALLOWED: "EGRESS_BLOCKED",
};

function readRuntimeField(
  env: ExternalMcpGatewayEnv | undefined,
  key: keyof ExternalMcpGatewayEnv,
): string | undefined {
  if (env && key in env) {
    const value = env[key];
    return typeof value === "string" ? value : undefined;
  }
  if (typeof process === "undefined") return undefined;
  const value = process.env[key];
  return typeof value === "string" ? value : undefined;
}

export function resolveExternalMcpGatewayConfig(
  env?: ExternalMcpGatewayEnv,
): ExternalMcpGatewayConfig | null {
  const rawUrl = readRuntimeField(env, "SAM_MCP_GATEWAY_URL")?.trim();
  const token = readRuntimeField(env, "SAM_MCP_GATEWAY_TOKEN")?.trim();
  const caller =
    readRuntimeField(env, "SAM_MCP_GATEWAY_CALLER")?.trim() || "openseo-app";
  if (!rawUrl || !token) return null;

  try {
    const parsed = new URL(rawUrl);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password
    ) {
      return null;
    }
    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    return {
      gatewayUrl: `${parsed.origin}${normalizedPath}`,
      token,
      caller,
    };
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function mapGatewayErrorCode(code: string): Error {
  if (code === "UPSTREAM_ERROR") {
    return new TypeError("fetch failed");
  }
  return new ExternalMcpEgressError(
    GATEWAY_ERROR_MAP[code] ?? "EGRESS_BLOCKED",
  );
}

/**
 * Returns a fetch implementation that routes EVERY outbound MCP HTTP call
 * through the dedicated pinned egress gateway (`POST /v1/mcp/forward`).
 * Fails closed with ZERO direct-network fallback if the gateway is unreachable.
 */
export function createPinnedGatewayFetch(
  config: ExternalMcpGatewayConfig,
): typeof fetch {
  const dial = config.fetch ?? globalThis.fetch.bind(globalThis);
  const forwardUrl = `${config.gatewayUrl}/v1/mcp/forward`;

  return async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const targetUrl = new URL(request.url);
    const method = request.method.toUpperCase();
    if (method !== "POST" && method !== "GET" && method !== "DELETE") {
      throw new ExternalMcpEgressError("EGRESS_BLOCKED");
    }

    const forwardHeaders: Record<string, string> = {};
    let customApiKeyHeader: string | null = null;
    request.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === "host" || lower === "content-length") return;
      if (STANDARD_FORWARD_HEADERS.has(lower)) {
        forwardHeaders[lower] = value;
      } else if (!customApiKeyHeader) {
        customApiKeyHeader = lower;
        forwardHeaders[lower] = value;
      }
    });

    let bodyBase64: string | null = null;
    if (method === "POST") {
      const rawBody = await request.clone().arrayBuffer();
      if (rawBody.byteLength > 0) {
        bodyBase64 = bytesToBase64(new Uint8Array(rawBody));
      }
    }

    let gatewayResponse: Response;
    try {
      gatewayResponse = await dial(forwardUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.token}`,
          "x-openseo-caller": config.caller,
        },
        body: JSON.stringify({
          targetUrl: targetUrl.toString(),
          expectedOrigin: targetUrl.origin,
          method,
          headers: forwardHeaders,
          customApiKeyHeader,
          bodyBase64,
          maxResponseBytes: config.maxResponseBytes,
        }),
        redirect: "manual",
        signal: init?.signal ?? request.signal,
      });
    } catch (error) {
      if (
        error instanceof ExternalMcpEgressError ||
        (error instanceof Error && error.name === "AbortError")
      ) {
        throw error;
      }
      // Gateway unreachable: fail closed, NEVER fall back to direct fetch.
      throw new ExternalMcpEgressError("EGRESS_BLOCKED");
    }

    const gatewayErrorCode = gatewayResponse.headers.get(
      "x-sam-mcp-gateway-error",
    );
    if (gatewayErrorCode) {
      void gatewayResponse.body?.cancel().catch(() => undefined);
      throw mapGatewayErrorCode(gatewayErrorCode);
    }

    const safeHeaders = new Headers();
    for (const name of ALLOWED_RESPONSE_HEADERS) {
      const value = gatewayResponse.headers.get(name);
      if (value) safeHeaders.set(name, value);
    }

    return new Response(gatewayResponse.body, {
      status: gatewayResponse.status,
      statusText: gatewayResponse.statusText,
      headers: safeHeaders,
    });
  };
}
