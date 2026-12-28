// Readiness probe helper for SAM's isolated Chromium/Playwright browser bridge.

import { z } from "zod";

const HEALTH_CHECK_TIMEOUT_MS = 3_000;
const UNCONFIGURED_HEALTH_ERROR =
  "Headless JS browser bridge is not configured in this environment. Use web_fetch for static HTML pages.";

export type BrowserBridgeConfig = {
  url: string | null;
  token: string | null;
  configured: boolean;
};

export const bridgeFailureSchema = z.object({
  ok: z.literal(false).optional(),
  reason: z.string().optional(),
  error: z.string().optional(),
  coldStart: z.boolean().optional(),
  blockedSubrequestsCount: z.number().int().nonnegative().optional(),
});

export function resolveBrowserBridgeConfig(
  readEnv: (key: string) => string | null | undefined,
): BrowserBridgeConfig {
  const rawUrl = readEnv("SAM_BROWSER_BRIDGE_URL")?.trim() ?? "";
  const token = readEnv("SAM_BROWSER_BRIDGE_TOKEN")?.trim() ?? "";
  let url: string | null = null;
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        url = parsed.toString().replace(/\/+$/, "");
      }
    } catch {
      url = null;
    }
  }
  const normalizedToken = token.length > 0 ? token : null;
  return {
    url,
    token: normalizedToken,
    configured: Boolean(url && normalizedToken),
  };
}

export function waitWithAbort(
  ms: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function isRetryableColdStartFailure(
  status: number,
  decoded: unknown,
): boolean {
  if (status !== 504 && status !== 502) return false;
  const parsed = bridgeFailureSchema.safeParse(decoded);
  if (!parsed.success || parsed.data.coldStart !== true) return false;
  return (
    parsed.data.reason === "timeout" ||
    parsed.data.reason === "browser_error" ||
    parsed.data.reason === "navigation_failed"
  );
}

export type BrowserBridgeHealth =
  | {
      ok: true;
      ready: boolean;
      warming: boolean;
      browserRunning: boolean;
      activeContexts: number;
      maxConcurrency: number;
      lastLaunchDurationMs: number | null;
    }
  | {
      ok: false;
      reason:
        | "browser_bridge_not_configured"
        | "timeout"
        | "network_error"
        | "invalid_response";
      error: string;
    };

const bridgeHealthSchema = z.object({
  ok: z.literal(true),
  ready: z.boolean().optional(),
  warming: z.boolean().optional(),
  browserRunning: z.boolean(),
  activeContexts: z.number().int().nonnegative(),
  maxConcurrency: z.number().int().positive(),
  lastLaunchDurationMs: z.number().nonnegative().nullable().optional(),
});

export async function checkBrowserBridgeHealth(options?: {
  bridgeUrl?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<BrowserBridgeHealth> {
  const bridgeUrl = options?.bridgeUrl?.trim().replace(/\/+$/, "") ?? "";
  if (!bridgeUrl) {
    return {
      ok: false,
      reason: "browser_bridge_not_configured",
      error: UNCONFIGURED_HEALTH_ERROR,
    };
  }
  const timeoutMs =
    typeof options?.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs >= 200
      ? Math.min(15_000, Math.round(options.timeoutMs))
      : HEALTH_CHECK_TIMEOUT_MS;
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
  const signals = options?.signal
    ? [options.signal, timeoutController.signal]
    : [timeoutController.signal];
  const fetchImpl = options?.fetchImpl ?? fetch;

  try {
    const response = await fetchImpl(`${bridgeUrl}/health`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.any(signals),
    });
    if (!response.ok) {
      return {
        ok: false,
        reason: "invalid_response",
        error: `Browser bridge health returned HTTP ${response.status}.`,
      };
    }
    const decoded: unknown = await response.json();
    const parsed = bridgeHealthSchema.safeParse(decoded);
    if (!parsed.success) {
      return {
        ok: false,
        reason: "invalid_response",
        error: "Browser bridge health returned an unexpected response shape.",
      };
    }
    return {
      ok: true,
      ready: parsed.data.ready ?? parsed.data.browserRunning,
      warming: parsed.data.warming ?? false,
      browserRunning: parsed.data.browserRunning,
      activeContexts: parsed.data.activeContexts,
      maxConcurrency: parsed.data.maxConcurrency,
      lastLaunchDurationMs: parsed.data.lastLaunchDurationMs ?? null,
    };
  } catch {
    if (timeoutController.signal.aborted && !options?.signal?.aborted) {
      return {
        ok: false,
        reason: "timeout",
        error: `Browser bridge health check timed out after ${timeoutMs}ms.`,
      };
    }
    return {
      ok: false,
      reason: "network_error",
      error: "Browser bridge health check failed.",
    };
  } finally {
    clearTimeout(timer);
  }
}
