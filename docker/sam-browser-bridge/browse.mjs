// Playwright navigation + SSRF route enforcement for the SAM browser bridge.

import { validateBrowserUrl } from "./ssrf.mjs";
import { extractRenderedPage } from "./extract.mjs";

const NETWORK_IDLE_WAIT_MS = 3_000;

export class RequestAbortedError extends Error {
  constructor() {
    super("Request aborted");
    this.name = "AbortError";
  }
}

export function safeErrorMessage(error) {
  if (error instanceof Error) return error.message.slice(0, 300);
  return "Browser operation failed.";
}

function isTimeoutError(error) {
  if (!error || typeof error !== "object") return false;
  if (error.name === "TimeoutError") return true;
  return /timed?\s*out|timeout/i.test(String(error.message ?? ""));
}

function isTransientNavigationError(error) {
  if (!error || typeof error !== "object") return false;
  if (isTimeoutError(error)) return true;
  const message = String(error.message ?? "");
  return /net::ERR_(?:CONNECTION_RESET|CONNECTION_CLOSED|EMPTY_RESPONSE|SOCKET_NOT_CONNECTED|CONNECTION_FAILED)|ECONNRESET|socket hang up/i.test(
    message,
  );
}

async function runBrowseAttempt(input) {
  const { currentBrowser, startUrl, options, abortSignal, onBlocked } = input;
  const context = await currentBrowser.newContext({
    serviceWorkers: "block",
    bypassCSP: false,
    ignoreHTTPSErrors: false,
    viewport: { width: 1280, height: 800 },
  });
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
            timeout: options.timeoutMs,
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
      timeout: options.timeoutMs,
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
      return { kind: "blocked" };
    }
    let redirectRequest = response?.request();
    while (redirectRequest) {
      const hopCheck = await validateBrowserUrl(redirectRequest.url());
      if (!hopCheck.ok) {
        onBlocked(true);
        return { kind: "blocked" };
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
    return { kind: "ok", page: pageData };
  } finally {
    abortSignal.removeEventListener("abort", onAbort);
    await closeContext();
  }
}

export async function executeBrowse(
  currentBrowser,
  startUrl,
  options,
  abortSignal,
) {
  let blockedSubrequestsCount = 0;
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    if (abortSignal.aborted) return { kind: "aborted" };
    let mainBlocked = false;
    try {
      const result = await runBrowseAttempt({
        currentBrowser,
        startUrl,
        options,
        abortSignal,
        onBlocked: (isMain) => {
          blockedSubrequestsCount += 1;
          if (isMain) mainBlocked = true;
        },
        getBlockedCount: () => blockedSubrequestsCount,
      });
      if (result.kind === "blocked" || mainBlocked) {
        return { kind: "blocked", blockedSubrequestsCount };
      }
      return { kind: "ok", page: result.page };
    } catch (error) {
      if (abortSignal.aborted || error instanceof RequestAbortedError) {
        return { kind: "aborted" };
      }
      if (mainBlocked) {
        return { kind: "blocked", blockedSubrequestsCount };
      }
      if (attempt === 0 && isTransientNavigationError(error)) continue;
      if (isTimeoutError(error)) {
        return { kind: "timeout", error };
      }
      return { kind: "failed", error };
    }
  }
  return {
    kind: "failed",
    error: new Error("Browser navigation retry budget exhausted."),
  };
}
