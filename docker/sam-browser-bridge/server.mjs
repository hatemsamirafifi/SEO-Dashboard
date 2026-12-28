// Isolated Chromium/Playwright browser bridge for SAM's web_browse tool.
//
// Each request gets an ephemeral browser context with service workers
// blocked, strict SSRF validation on every request/redirect/subresource,
// bounded concurrency, and a lazy idle-shut-down Chromium process.

import http from "node:http";
import { chromium } from "playwright-core";
import { validateBrowserUrl } from "./ssrf.mjs";
import { executeBrowse, safeErrorMessage } from "./browse.mjs";
import {
  BodyError,
  isAuthorized,
  parseBrowseInput,
  readJsonBody,
  sendJson,
} from "./request.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {import("@playwright/test").Browser} Browser */

const CHROMIUM_ARGS = [
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--no-first-run",
  "--disable-extensions",
  "--disable-background-networking",
];

/**
 * @param {string | undefined} value
 * @param {number} fallback
 * @param {number} min
 * @returns {number}
 */
function parseInteger(value, fallback, min) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

const PORT = parseInteger(process.env.PORT, 4310, 1);
const TOKEN = process.env.SAM_BROWSER_BRIDGE_TOKEN ?? "";
const MAX_CONCURRENCY = parseInteger(
  process.env.SAM_BROWSER_MAX_CONCURRENCY,
  2,
  1,
);
const IDLE_SHUTDOWN_MS = parseInteger(
  process.env.SAM_BROWSER_IDLE_SHUTDOWN_MS,
  600_000,
  0,
);
const LAUNCH_TIMEOUT_MS = parseInteger(
  process.env.SAM_BROWSER_LAUNCH_TIMEOUT_MS,
  20_000,
  2_000,
);
const PREWARM_ENABLED = !["false", "0", "no", "off"].includes(
  String(process.env.SAM_BROWSER_PREWARM ?? "true")
    .trim()
    .toLowerCase(),
);
const MIN_NAV_BUDGET_MS = 2_000;

/** @type {Browser | null} */
let browser = null;
/** @type {Promise<Browser> | null} */
let browserLaunchPromise = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let idleTimer = null;
/** @type {number | null} */
let lastLaunchDurationMs = null;
let activeContexts = 0;

function isBrowserRunning() {
  try {
    return Boolean(browser && browser.isConnected());
  } catch {
    return false;
  }
}

/** @returns {Promise<Browser>} */
async function getBrowser() {
  if (browser && isBrowserRunning()) return browser;
  if (!browserLaunchPromise) {
    const launchStartedAt = Date.now();
    /** @type {ReturnType<typeof setTimeout> | null} */
    let launchTimer = null;
    /** @type {Promise<Browser>} */
    const rawLaunch = chromium.launch({
      headless: true,
      // Chrome sandbox stays enabled. Only add --no-sandbox after verifying
      // an actual sandbox startup failure in the target environment.
      args: CHROMIUM_ARGS,
    });
    const launchAttempt = rawLaunch.then((launched) => {
      browser = launched;
      lastLaunchDurationMs = Date.now() - launchStartedAt;
      launched.on("disconnected", () => {
        if (browser === launched) browser = null;
      });
      return launched;
    });
    const timeoutGuard = new Promise((_, reject) => {
      launchTimer = setTimeout(() => {
        reject(
          new Error(`Browser launch timed out after ${LAUNCH_TIMEOUT_MS}ms.`),
        );
      }, LAUNCH_TIMEOUT_MS);
      launchTimer.unref?.();
    });
    browserLaunchPromise = Promise.race([launchAttempt, timeoutGuard])
      .catch((error) => {
        // Ensure a late launch that resolved after timeout does not leak.
        void launchAttempt
          .then((late) => {
            if (browser === late) browser = null;
            return late.close().catch(() => {});
          })
          .catch(() => {});
        throw error;
      })
      .finally(() => {
        if (launchTimer) clearTimeout(launchTimer);
        browserLaunchPromise = null;
        if (activeContexts === 0) scheduleIdleShutdown();
      });
  }
  return browserLaunchPromise;
}

/**
 * @param {Promise<Browser>} promise
 * @param {AbortSignal} abortSignal
 * @returns {Promise<Browser>}
 */
function awaitBrowserWithAbort(promise, abortSignal) {
  if (abortSignal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException("Aborted", "AbortError"));
    };
    abortSignal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        abortSignal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        abortSignal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function closeBrowser() {
  const current = browser;
  browser = null;
  if (!current) return;
  try {
    await current.close();
  } catch {
    // Ignore shutdown races.
  }
}

function scheduleIdleShutdown() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (!browser || activeContexts > 0 || IDLE_SHUTDOWN_MS <= 0) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (activeContexts === 0) {
      void closeBrowser();
    }
  }, IDLE_SHUTDOWN_MS);
  idleTimer.unref?.();
}

function tryAcquireSlot() {
  if (activeContexts >= MAX_CONCURRENCY) return false;
  activeContexts += 1;
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  return true;
}

function releaseSlot() {
  activeContexts = Math.max(0, activeContexts - 1);
  if (activeContexts === 0) scheduleIdleShutdown();
}

/**
 * @param {IncomingMessage} req
 * @param {ServerResponse} res
 */
async function handleBrowse(req, res) {
  if (!TOKEN) {
    req.resume();
    sendJson(res, 503, {
      ok: false,
      reason: "browser_bridge_not_configured",
      error: "SAM_BROWSER_BRIDGE_TOKEN is not configured.",
    });
    return;
  }
  if (!isAuthorized(req, TOKEN)) {
    req.resume();
    res.setHeader("www-authenticate", "Bearer");
    sendJson(res, 401, {
      ok: false,
      reason: "unauthorized",
      error: "Invalid or missing bearer token.",
    });
    return;
  }

  /** @type {unknown} */
  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    const code = error instanceof BodyError ? error.code : "request_error";
    if (code === "aborted") return;
    if (code === "payload_too_large") {
      sendJson(res, 413, {
        ok: false,
        reason: "payload_too_large",
        error: "Request body exceeds the 32KB limit.",
      });
      return;
    }
    sendJson(res, 400, {
      ok: false,
      reason: code === "invalid_json" ? "invalid_json" : "invalid_request",
      error:
        code === "invalid_json"
          ? "Request body must be valid JSON."
          : "Could not read request body.",
    });
    return;
  }

  const parsedInput = parseBrowseInput(body);
  if (!parsedInput.ok) {
    sendJson(res, 400, {
      ok: false,
      reason: "invalid_request",
      error: parsedInput.error,
    });
    return;
  }

  // Validate the start URL before any browser/context exists.
  const validated = await validateBrowserUrl(parsedInput.url);
  if (!validated.ok) {
    sendJson(res, 403, {
      ok: false,
      reason: "blocked_ssrf",
      error: `URL blocked by browser SSRF policy (${validated.reason}).`,
    });
    return;
  }

  if (!tryAcquireSlot()) {
    sendJson(res, 429, {
      ok: false,
      reason: "too_many_concurrent_requests",
      error: `Browser bridge is at capacity (${MAX_CONCURRENCY} concurrent pages).`,
    });
    return;
  }

  const abortController = new AbortController();
  const abort = () => {
    if (!abortController.signal.aborted) abortController.abort();
  };
  const onRequestClose = () => {
    // IncomingMessage 'close' fires on normal body completion on modern Node;
    // only treat it as abort if the response side is already destroyed.
    if (!res.writableEnded && res.destroyed) abort();
  };
  const onResponseClose = () => {
    if (!res.writableFinished) abort();
  };
  req.on("close", onRequestClose);
  req.on("aborted", abort);
  res.on("close", onResponseClose);

  const wasColdStart = !isBrowserRunning();
  const requestDeadlineMs = Date.now() + parsedInput.options.timeoutMs;
  try {
    const currentBrowser = await awaitBrowserWithAbort(
      getBrowser(),
      abortController.signal,
    );
    const remainingBudgetMs = requestDeadlineMs - Date.now();
    if (remainingBudgetMs < MIN_NAV_BUDGET_MS) {
      sendJson(res, 504, {
        ok: false,
        reason: "timeout",
        coldStart: wasColdStart,
        error: `Browser cold start consumed the ${parsedInput.options.timeoutMs}ms budget.`,
      });
      return;
    }
    const outcome = await executeBrowse(
      currentBrowser,
      validated.url.toString(),
      { ...parsedInput.options, timeoutMs: remainingBudgetMs },
      abortController.signal,
      requestDeadlineMs,
    );
    if (outcome.kind === "aborted") return;
    if (outcome.kind === "blocked") {
      sendJson(res, 403, {
        ok: false,
        reason: "blocked_ssrf",
        error: "Main navigation blocked by browser SSRF policy.",
        blockedSubrequestsCount: outcome.blockedSubrequestsCount,
      });
      return;
    }
    if (outcome.kind === "timeout") {
      sendJson(res, 504, {
        ok: false,
        reason: "timeout",
        coldStart: wasColdStart,
        error: `Navigation timed out after ${parsedInput.options.timeoutMs}ms.`,
      });
      return;
    }
    if (outcome.kind === "failed") {
      sendJson(res, 502, {
        ok: false,
        reason: "navigation_failed",
        coldStart: wasColdStart,
        error: safeErrorMessage(outcome.error),
      });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      url: validated.url.toString(),
      ...outcome.page,
    });
  } catch (error) {
    if (abortController.signal.aborted) return;
    const isLaunchTimeout =
      error instanceof Error && /timed out/i.test(error.message);
    sendJson(res, isLaunchTimeout ? 504 : 502, {
      ok: false,
      reason: isLaunchTimeout ? "timeout" : "browser_error",
      coldStart: wasColdStart,
      error: safeErrorMessage(error),
    });
  } finally {
    req.off("close", onRequestClose);
    req.off("aborted", abort);
    res.off("close", onResponseClose);
    releaseSlot();
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && requestUrl.pathname === "/health") {
      const ready = isBrowserRunning();
      sendJson(res, 200, {
        ok: true,
        status: "healthy",
        ready,
        warming: Boolean(browserLaunchPromise),
        activeContexts,
        maxConcurrency: MAX_CONCURRENCY,
        browserRunning: ready,
        lastLaunchDurationMs,
      });
      return;
    }
    if (req.method === "POST" && requestUrl.pathname === "/v1/browse") {
      await handleBrowse(req, res);
      return;
    }
    if (
      requestUrl.pathname === "/health" ||
      requestUrl.pathname === "/v1/browse"
    ) {
      sendJson(res, 405, {
        ok: false,
        reason: "method_not_allowed",
        error: "Method not allowed.",
      });
      return;
    }
    sendJson(res, 404, {
      ok: false,
      reason: "not_found",
      error: "Not found.",
    });
  } catch (error) {
    sendJson(res, 500, {
      ok: false,
      reason: "internal_error",
      error: safeErrorMessage(error),
    });
  }
});

async function shutdown() {
  try {
    server.close();
  } catch {
    // Ignore.
  }
  if (idleTimer) clearTimeout(idleTimer);
  await closeBrowser();
  process.exit(0);
}

process.on("SIGTERM", () => {
  void shutdown();
});
process.on("SIGINT", () => {
  void shutdown();
});

server.listen(PORT, "0.0.0.0", () => {
  process.stdout.write(`sam-browser-bridge listening on ${PORT}\n`);
  if (PREWARM_ENABLED) {
    void getBrowser().catch((error) => {
      process.stderr.write(
        `sam-browser-bridge prewarm failed: ${safeErrorMessage(error)}\n`,
      );
    });
  }
});
