import {
  normalizeAndValidateStartUrl,
  validateExternalMcpEndpointUrl,
  type StartUrlValidationOptions,
} from "@/server/lib/audit/url-policy";
import { AppError } from "@/server/lib/errors";
import { getOptionalEnvValue } from "@/server/lib/runtime-env";

export type ExternalMcpEgressMode =
  | "disabled"
  | "pinned_gateway"
  | "workers_platform_https_only";

export type ExternalMcpEgressPolicy = {
  enabled: boolean;
  mode: ExternalMcpEgressMode;
};

export type ExternalMcpDeploymentRuntime =
  | "hosted_cloudflare_workers"
  | "local_wrangler"
  | "self_hosted_docker"
  | "unknown";

export type ExternalMcpEgressEnv = {
  SAM_EXTERNAL_MCP_ENABLED?: string | boolean;
  SAM_EXTERNAL_MCP_EGRESS_MODE?: string;
  AUTH_MODE?: string;
  NODE_ENV?: string;
  SAM_MCP_GATEWAY_URL?: string;
  SAM_MCP_GATEWAY_TOKEN?: string;
  SAM_MCP_GATEWAY_CALLER?: string;
};

export type ExternalMcpRuntimePolicy = ExternalMcpEgressPolicy & {
  runtime: ExternalMcpDeploymentRuntime;
  allowed: boolean;
  reason?: string;
};

function readEnvString(
  env: ExternalMcpEgressEnv | undefined,
  key: keyof ExternalMcpEgressEnv,
): string | undefined {
  if (env && key in env) {
    const val = env[key];
    return typeof val === "string" ? val : undefined;
  }
  if (typeof process === "undefined") return undefined;
  const val = process.env[key];
  return typeof val === "string" ? val : undefined;
}

export function detectExternalMcpDeploymentRuntime(
  env?: ExternalMcpEgressEnv,
): ExternalMcpDeploymentRuntime {
  if (globalThis.navigator?.userAgent === "Cloudflare-Workers") {
    const authMode = readEnvString(env, "AUTH_MODE");
    const nodeEnv = readEnvString(env, "NODE_ENV");
    if (
      authMode === "local_noauth" ||
      nodeEnv === "development" ||
      nodeEnv === "test"
    ) {
      return "local_wrangler";
    }
    return "hosted_cloudflare_workers";
  }
  if (typeof process !== "undefined") return "self_hosted_docker";
  return "unknown";
}

export async function readRuntimeExternalMcpEgressEnv(): Promise<ExternalMcpEgressEnv> {
  const [
    SAM_EXTERNAL_MCP_ENABLED,
    SAM_EXTERNAL_MCP_EGRESS_MODE,
    AUTH_MODE,
    NODE_ENV,
    SAM_MCP_GATEWAY_URL,
    SAM_MCP_GATEWAY_TOKEN,
    SAM_MCP_GATEWAY_CALLER,
  ] = await Promise.all([
    getOptionalEnvValue("SAM_EXTERNAL_MCP_ENABLED"),
    getOptionalEnvValue("SAM_EXTERNAL_MCP_EGRESS_MODE"),
    getOptionalEnvValue("AUTH_MODE"),
    getOptionalEnvValue("NODE_ENV"),
    getOptionalEnvValue("SAM_MCP_GATEWAY_URL"),
    getOptionalEnvValue("SAM_MCP_GATEWAY_TOKEN"),
    getOptionalEnvValue("SAM_MCP_GATEWAY_CALLER"),
  ]);
  return {
    SAM_EXTERNAL_MCP_ENABLED,
    SAM_EXTERNAL_MCP_EGRESS_MODE,
    AUTH_MODE,
    NODE_ENV,
    SAM_MCP_GATEWAY_URL,
    SAM_MCP_GATEWAY_TOKEN,
    SAM_MCP_GATEWAY_CALLER,
  };
}

export function resolveExternalMcpEgressPolicy(
  env?: ExternalMcpEgressEnv,
): ExternalMcpEgressPolicy {
  const runtime: ExternalMcpEgressEnv =
    env ??
    (typeof process === "undefined"
      ? {}
      : {
          SAM_EXTERNAL_MCP_ENABLED: process.env.SAM_EXTERNAL_MCP_ENABLED,
          SAM_EXTERNAL_MCP_EGRESS_MODE:
            process.env.SAM_EXTERNAL_MCP_EGRESS_MODE,
        });
  const mode = runtime.SAM_EXTERNAL_MCP_EGRESS_MODE;
  const enabled = runtime.SAM_EXTERNAL_MCP_ENABLED;
  if (
    (enabled === true || enabled === "true") &&
    (mode === "pinned_gateway" || mode === "workers_platform_https_only")
  ) {
    return { enabled: true, mode };
  }
  return { enabled: false, mode: "disabled" };
}

export function resolveExternalMcpRuntimePolicy(
  env?: ExternalMcpEgressEnv,
): ExternalMcpRuntimePolicy {
  const policy = resolveExternalMcpEgressPolicy(env);
  const runtime = detectExternalMcpDeploymentRuntime(env);
  if (!policy.enabled) {
    return { ...policy, runtime, allowed: false, reason: "disabled" };
  }
  if (
    policy.mode === "workers_platform_https_only" &&
    runtime !== "hosted_cloudflare_workers"
  ) {
    return {
      ...policy,
      runtime,
      allowed: false,
      reason: "workers_edge_policy_unavailable_on_runtime",
    };
  }
  return { ...policy, runtime, allowed: true };
}

const egressMessages = {
  EGRESS_BLOCKED: "External MCP request blocked by egress policy.",
  INVALID_ENDPOINT: "External MCP requires a valid HTTPS endpoint.",
  REDIRECT_BLOCKED: "External MCP redirects are blocked.",
  RESPONSE_TOO_LARGE: "External MCP response exceeded the byte limit.",
  REQUEST_TIMEOUT: "External MCP request timed out.",
  TLS_ERROR: "External MCP TLS verification failed.",
};

export type ExternalMcpEgressErrorCode = keyof typeof egressMessages;

export class ExternalMcpEgressError extends Error {
  constructor(readonly code: ExternalMcpEgressErrorCode) {
    super(egressMessages[code]);
    this.name = "ExternalMcpEgressError";
  }
}

export type ExternalMcpFetchOptions = {
  validatedEndpointUrl: string;
  timeoutMs: number;
  maxResponseBytes?: number;
  dnsLookup?: StartUrlValidationOptions["dnsLookup"];
  fetch?: typeof fetch;
  allowInsecureHttpForTests?: boolean;
  /** Set true ONLY when dialing via a trusted pinned egress gateway. */
  skipPreflightDns?: boolean;
};

function parseEndpoint(input: string): URL {
  try {
    const url = new URL(input);
    const authority = /^https?:\/\/([^/?#]+)/i.exec(input)?.[1];
    if (
      !authority ||
      authority.includes("@") ||
      authority.includes("%") ||
      /[\\\s]/.test(authority) ||
      /[\t\r\n]/.test(input)
    ) {
      throw new ExternalMcpEgressError("INVALID_ENDPOINT");
    }
    return url;
  } catch {
    throw new ExternalMcpEgressError("INVALID_ENDPOINT");
  }
}

export function withExternalMcpAbort<T>(
  pending: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void pending.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort);
    });
  });
}

function isTlsFailure(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    typeof cause.code === "string" &&
    /^(?:ERR_(?:TLS|SSL|OSSL)_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|UNABLE_TO_VERIFY_LEAF_SIGNATURE$|UNABLE_TO_GET_ISSUER_CERT)/.test(
      cause.code,
    )
  );
}

async function boundedResponse(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Response> {
  if (!response.body) return response;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await withExternalMcpAbort(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes)
        throw new ExternalMcpEgressError("RESPONSE_TOO_LARGE");
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

/**
 * DoH is a preflight. In Node, a trusted Undici dispatcher can pin the actual
 * connection to an approved address using a connector/lookup while preserving
 * the original Host header, TLS SNI, and certificate verification.
 * Cloudflare's hosted Workers edge blocks private targets at the network
 * boundary. global_fetch_strictly_public controls same-zone routing; Workers
 * fetch cannot accept a custom TCP lookup to pin a connection.
 * Self-hosted Docker/local workerd needs a controlled outbound egress gateway
 * for arbitrary endpoints. Its gateway must resolve, validate and pin at dial
 * time, independently of the DoH result here.
 */
export function createExternalMcpFetch(
  options: ExternalMcpFetchOptions,
): typeof fetch {
  const maxBytes = options.maxResponseBytes ?? 1_000_000;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError(
      "External MCP requires a positive response byte limit.",
    );
  }
  const endpoint = parseEndpoint(options.validatedEndpointUrl);
  const expectedOrigin = endpoint.origin;
  const localHttpTest =
    options.allowInsecureHttpForTests === true &&
    endpoint.protocol === "http:" &&
    ["127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if (
    endpoint.protocol !== "https:" &&
    !(
      options.allowInsecureHttpForTests === true &&
      endpoint.protocol === "http:"
    )
  ) {
    throw new ExternalMcpEgressError("INVALID_ENDPOINT");
  }

  return async (input, init) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = parseEndpoint(rawUrl);
    // Reject before forwarding any request headers, including custom credentials.
    if (url.origin !== expectedOrigin)
      throw new ExternalMcpEgressError("EGRESS_BLOCKED");

    const timeout = AbortSignal.timeout(options.timeoutMs);
    const callerSignal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const signal = callerSignal
      ? AbortSignal.any([callerSignal, timeout])
      : timeout;
    try {
      signal.throwIfAborted();
      if (!localHttpTest && !options.skipPreflightDns) {
        try {
          const dnsOptions = {
            dnsLookup: options.dnsLookup,
            failClosedOnDnsError: true,
          };
          await withExternalMcpAbort(
            endpoint.protocol === "https:"
              ? validateExternalMcpEndpointUrl(
                  options.validatedEndpointUrl,
                  dnsOptions,
                )
              : normalizeAndValidateStartUrl(
                  options.validatedEndpointUrl,
                  dnsOptions,
                ),
            signal,
          );
        } catch (error) {
          if (error instanceof AppError) {
            throw new ExternalMcpEgressError(
              error.code === "VALIDATION_ERROR"
                ? "INVALID_ENDPOINT"
                : "EGRESS_BLOCKED",
            );
          }
          throw error;
        }
      }

      signal.throwIfAborted();
      const request = new Request(input, {
        ...init,
        redirect: "manual",
        signal,
      });
      request.headers.delete("host");
      const dial = options.fetch ?? globalThis.fetch.bind(globalThis);
      const response = await withExternalMcpAbort(dial(request), signal);
      if (
        response.redirected ||
        (response.status >= 300 && response.status < 400)
      ) {
        void response.body?.cancel().catch(() => undefined);
        throw new ExternalMcpEgressError("REDIRECT_BLOCKED");
      }
      return await boundedResponse(response, maxBytes, signal);
    } catch (error) {
      if (signal.aborted) {
        if (signal.reason === timeout.reason) {
          throw new ExternalMcpEgressError("REQUEST_TIMEOUT");
        }
        signal.throwIfAborted();
      }
      if (isTlsFailure(error)) throw new ExternalMcpEgressError("TLS_ERROR");
      throw error;
    }
  };
}
