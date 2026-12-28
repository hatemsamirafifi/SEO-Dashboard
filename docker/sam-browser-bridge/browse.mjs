// Playwright navigation + SSRF route enforcement for the SAM browser bridge.

import { validateBrowserUrl } from "./ssrf.mjs";
import { extractRenderedPage } from "./extract.mjs";

/** @typedef {import("@playwright/test").Browser} Browser */
/** @typedef {import("./request.mjs").BrowseOptions} BrowseOptions */

const NETWORK_IDLE_WAIT_MS = 3_000;
const MIN_ATTEMPT_TIMEOUT_MS = 1_000;
const MIN_RETRY_REMAINING_MS = 3_000;

export class RequestAbortedError extends Error {
  constructor() {
    super("Request aborted");
    this.name = "AbortError";
  }
}

/** @param {unknown} error */
export function safeErrorMessage(error) {
  if (error instanceof Error) return error.message.slice(0, 300);
  return "Browser operation failed.";
}

/** @param {unknown} error */
function readErrorMessage(error) {
  if (error instanceof Error) return error.message;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return typeof error === "string" ? error : "";
}

/** @param {unknown} error */
function isTimeoutError(error) {
  if (!error || typeof error !== "object") return false;
  if ("name" in error && error.name === "TimeoutError") return true;
  return /timed?\s*out|timeout/i.test(readErrorMessage(error));
}

/** @param {unknown} error */
function isTransientNavigationError(error) {
  if (!error || typeof error !== "object") return false;
  if (isTimeoutError(error)) return true;
  return /net::ERR_(?:CONNECTION_RESET|CONNECTION_CLOSED|EMPTY_RESPONSE|SOCKET_NOT_CONNECTED|CONNECTION_FAILED)|ECONNRESET|socket hang up/i.test(
    readErrorMessage(error),
  );
}

/**
 * @param {{
 *   currentBrowser: Browser;
 *   startUrl: string;
 *   options: BrowseOptions;
 *   abortSignal: AbortSignal;
 *   attemptTimeoutMs: number;
 *   onBlocked: (isMain: boolean) => void;
 *   getBlockedCount: () => number;
 * }} input
 */
async function runBrowseAttempt(input) {
  const {
    currentBrowser,
    startUrl,
    options,
    abortSignal,
    attemptTimeoutMs,
    onBlocked,
  } = input;
  const context = await currentBrowser.newContext({
    serviceWorkers: "block",
    bypassCSP: false,
    ignoreHTTPSErrors: false,
    viewport: { width: 1280, height: 800 },
  });
  /** @type {Promise<void> | null} */
  let closePromise = null;
  const closeContext = () => {
    if (!closePromise) {
      closePromise = context.close().catch(() => {
        // Context may already be closed after abort.
      });
    }
    return closePromise;
  };
  const onAbort = () => {
    void closeContext();
  };
  if (abortSignal.aborted) {
    await closeContext();
    throw new RequestAbortedError();
  }
  abortSignal.addEventListener("abort", onAbort, { once: true });
  try {
    const page = await context.newPage();
    await context.route("**/*", async (route) => {
      const request = route.request();
      const check = await validateBrowserUrl(request.url());
      let isMain = false;
      try {
        isMain =
          request.isNavigationRequest() && request.frame() === page.mainFrame();
      } catch {
        isMain = request.isNavigationRequest();
      }
      if (!check.ok) {
        onBlocked(isMain);
        try {
          await route.abort("blockedbyclient");
        } catch {
          // Request already gone.
        }
        return;
      }
      if (isMain) {
        try {
          const hop = await route.fetch({
            maxRedirects: 0,
            timeout: attemptTimeoutMs,
          });
          const status = hop.status();
          const location = hop.headers().location;
          if (status >= 300 && status < 400 && location) {
            const targetUrl = new URL(location, request.url()).toString();
            const hopCheck = await validateBrowserUrl(targetUrl);
            if (!hopCheck.ok) {
              onBlocked(true);
              await hop.dispose().catch(() => {});
              await route.abort("blockedbyclient").catch(() => {});
              return;
            }
          }
          await route.fulfill({ response: hop });
          return;
        } catch {
          onBlocked(false);
          await route.abort("failed").catch(() => {});
          return;
        }
      }
      try {
        await route.continue();
      } catch {
        // Request already gone.
      }
    });
    if (abortSignal.aborted) throw new RequestAbortedError();
    const response = await page.goto(startUrl, {
      waitUntil: options.waitUntil,
      timeout: attemptTimeoutMs,
    });
    if (abortSignal.aborted) throw new RequestAbortedError();
    try {
      await page.waitForLoadState("networkidle", {
        timeout: NETWORK_IDLE_WAIT_MS,
      });
    } catch {
      // Bounded idle wait: keep whatever rendered before idle timeout.
    }
    if (abortSignal.aborted) throw new RequestAbortedError();

    const finalCheck = await validateBrowserUrl(page.url());
    if (!finalCheck.ok) {
      onBlocked(true);
      return { kind: /** @type {const} */ ("blocked") };
    }
    let redirectRequest = response?.request() ?? null;
    while (redirectRequest) {
      const hopCheck = await validateBrowserUrl(redirectRequest.url());
      if (!hopCheck.ok) {
        onBlocked(true);
        return { kind: /** @type {const} */ ("blocked") };
      }
      redirectRequest = redirectRequest.redirectedFrom();
    }
    if (abortSignal.aborted) throw new RequestAbortedError();
    const statusCode = response ? response.status() : 0;
    const pageData = await extractRenderedPage(page, {
      finalUrl: page.url(),
      statusCode,
      blockedSubrequestsCount: input.getBlockedCount(),
      captureScreenshot: options.captureScreenshot,
      maxExcerptChars: options.maxExcerptChars,
    });
    if (abortSignal.aborted) throw new RequestAbortedError();
    return { kind: /** @type {const} */ ("ok"), page: pageData };
  } finally {
    abortSignal.removeEventListener("abort", onAbort);
    await closeContext();
  }
}

/**
 * @param {Browser} currentBrowser
 * @param {string} startUrl
 * @param {BrowseOptions} options
 * @param {AbortSignal} abortSignal
 * @param {number} [deadlineMs]
 */
export async function executeBrowse(
  currentBrowser,
  startUrl,
  options,
  abortSignal,
  deadlineMs,
) {
  const effectiveDeadlineMs =
    typeof deadlineMs === "number" && Number.isFinite(deadlineMs)
      ? deadlineMs
      : Date.now() + options.timeoutMs;
  let blockedSubrequestsCount = 0;
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    if (abortSignal.aborted) return { kind: /** @type {const} */ ("aborted") };
    const remainingMs = effectiveDeadlineMs - Date.now();
    const attemptTimeoutMs = Math.max(
      MIN_ATTEMPT_TIMEOUT_MS,
      Math.min(options.timeoutMs, Math.round(remainingMs)),
    );
    let mainBlocked = false;
    try {
      const result = await runBrowseAttempt({
        currentBrowser,
        startUrl,
        options,
        abortSignal,
        attemptTimeoutMs,
        onBlocked: (isMain) => {
          blockedSubrequestsCount += 1;
          if (isMain) mainBlocked = true;
        },
        getBlockedCount: () => blockedSubrequestsCount,
      });
      if (result.kind === "blocked" || mainBlocked) {
        return {
          kind: /** @type {const} */ ("blocked"),
          blockedSubrequestsCount,
        };
      }
      return { kind: /** @type {const} */ ("ok"), page: result.page };
    } catch (error) {
      if (abortSignal.aborted || error instanceof RequestAbortedError) {
        return { kind: /** @type {const} */ ("aborted") };
      }
      if (mainBlocked) {
        return {
          kind: /** @type {const} */ ("blocked"),
          blockedSubrequestsCount,
        };
      }
      const remainingAfterAttemptMs = effectiveDeadlineMs - Date.now();
      if (
        attempt === 0 &&
        isTransientNavigationError(error) &&
        remainingAfterAttemptMs >= MIN_RETRY_REMAINING_MS
      ) {
        continue;
      }
      if (isTimeoutError(error)) {
        return { kind: /** @type {const} */ ("timeout"), error };
      }
      return { kind: /** @type {const} */ ("failed"), error };
    }
  }
  return {
    kind: /** @type {const} */ ("failed"),
    error: new Error("Browser navigation retry budget exhausted."),
  };
}
