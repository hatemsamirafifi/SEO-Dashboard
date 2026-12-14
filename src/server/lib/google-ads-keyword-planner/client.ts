import { z } from "zod";
import {
  KeywordPlannerAuthError,
  KeywordPlannerError,
  KeywordPlannerQuotaError,
  KeywordPlannerValidationError,
} from "./types";
import type { KeywordPlannerErrorOptions } from "./errors";

/** Isolated transport for the ORGANIZATION-LEVEL shared planner provider.
 *  - Endpoint allowlist: only keyword-historical-metrics and one fixed
 *    read-only `customer` row query for explicit manual verification.
 *  - Headers: bearer token, JSON content type, optional 10-digit
 *    login-customer-id. The `developer-token` header is SUNSET 2026-09-09
 *    and is deliberately never sent (API access follows the Cloud project).
 *  - Policy: exactly one attempt, ZERO automatic retries (including 429 and
 *    5xx), configurable timeout with AbortSignal support.
 *  - Evidence-based billing classification: every thrown error carries a
 *    `billingOutcome` derived from actual dispatch evidence (GoogleAdsFailure
 *    envelope, Google `request-id`, dispatch duration). Only proven
 *    pre-dispatch failures release; everything that reached Google either
 *    commits ("consumed") or holds worst-case ("uncertain"). */

export const KEYWORD_PLANNER_API_BASE_URL = "https://googleads.googleapis.com";

/** Strictly read-only, single-row verification query (manual connection test
 *  ONLY). No GAQL beyond this fixed statement may ever be dispatched. */
export const KEYWORD_PLANNER_CUSTOMER_VERIFICATION_QUERY =
  "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.test_account, customer.manager FROM customer LIMIT 1";

const HISTORICAL_METRICS_PATH_PATTERN =
  /^\/v26\/customers\/\d{10}:generateKeywordHistoricalMetrics$/;
const CUSTOMER_SEARCH_PATH_PATTERN =
  /^\/v26\/customers\/\d{10}\/googleAds:search$/;

export type KeywordPlannerCustomerRow = {
  id: string;
  descriptiveName: string | null;
  currencyCode: string | null;
  timeZone: string | null;
  testAccount: boolean;
  manager: boolean;
};

export type KeywordPlannerUpstreamResult = {
  rawJson: unknown;
  status: number;
  providerTimestamp: string;
  /** Google Ads `request-id` (response header `request-id` or the parsed
   *  GoogleAdsFailure requestId): proves Google Ads processed the operation. */
  googleRequestId: string | null;
  /** Wall-clock duration of the dispatch (network round trip only). */
  durationMs: number;
};

function assertAllowedEndpoint(path: string): void {
  const allowed =
    HISTORICAL_METRICS_PATH_PATTERN.test(path) ||
    CUSTOMER_SEARCH_PATH_PATTERN.test(path);
  if (!allowed) {
    throw new KeywordPlannerValidationError(
      "Refused: endpoint is not on the Keyword Planner allowlist (campaigns, " +
        "ad_group, conversion and mutate endpoints are forbidden).",
      { billingOutcome: "released" },
    );
  }
}

/** Public guard so callers can pre-derive planner paths they may ever call. */
export function assertKeywordPlannerEndpointAllowed(path: string): void {
  assertAllowedEndpoint(path);
}

const customerRowSchema = z.object({
  customer: z
    .object({
      id: z.string().regex(/^\d+$/),
      descriptiveName: z.string().optional(),
      currencyCode: z
        .string()
        .regex(/^[A-Z]{3}$/)
        .optional(),
      timeZone: z.string().optional(),
      testAccount: z.boolean().optional(),
      manager: z.boolean().optional(),
    })
    .optional(),
});
const searchResultPageSchema = z.object({
  results: z.array(z.unknown()).optional(),
});

const emptyBodySchema = z.record(z.string(), z.unknown());

// ---------------------------------------------------------------------------
// Google Ads REST error envelope evidence parsing (both `{error:{…}}` and
// `[{error:{…}}]` shapes; untrusted data validated with Zod at the boundary).
// ---------------------------------------------------------------------------

const googleAdsFailureEntrySchema = z.object({
  "@type": z.string().optional(),
  errors: z
    .array(
      z
        .object({
          errorCode: z.unknown().optional(),
          message: z.string().optional(),
          requestId: z.string().optional(),
        })
        .passthrough(),
    )
    .optional(),
});

const googleAdsErrorOuterSchema = z.object({
  error: z
    .object({
      code: z.number().optional(),
      message: z.string().optional(),
      status: z.string().optional(),
      details: z.array(z.unknown()).optional(),
    })
    .passthrough(),
});

function isGoogleAdsFailureDetail(
  detail: z.infer<typeof googleAdsFailureEntrySchema>,
): boolean {
  const type = detail["@type"];
  return Boolean(type && type.includes("GoogleAdsFailure"));
}

export type GoogleAdsFailureEvidence = {
  /** A GoogleAdsFailure detail (or structured `errors` array) was found. */
  failurePresent: boolean;
  /** requestId from the parsed failure entries, when present. */
  requestId: string | null;
};

function evaluateEnvelopeEntry(body: unknown): GoogleAdsFailureEvidence {
  const parsed = googleAdsErrorOuterSchema.safeParse(body);
  if (!parsed.success) return { failurePresent: false, requestId: null };
  const error = parsed.data.error;
  const details = error.details ?? [];
  for (const detail of details) {
    const entry = googleAdsFailureEntrySchema.safeParse(detail);
    if (!entry.success) continue;
    if (isGoogleAdsFailureDetail(entry.data)) {
      const failures = entry.data.errors ?? [];
      const requestId =
        failures.find(
          (row) => typeof row.requestId === "string" && row.requestId !== "",
        )?.requestId ?? null;
      return { failurePresent: true, requestId };
    }
    if ((entry.data.errors ?? []).length > 0) {
      // Structured `errors` array with errorCode entries — same evidence class.
      return { failurePresent: true, requestId: null };
    }
  }
  return { failurePresent: false, requestId: null };
}

/** Supports `{ error: { … } }` and `[{ error: { … } }]` REST envelopes. */
function evaluateGoogleAdsFailureEvidence(
  body: unknown,
): GoogleAdsFailureEvidence {
  const entries = Array.isArray(body) ? body : [body];
  for (const entry of entries) {
    const evidence = evaluateEnvelopeEntry(entry);
    if (evidence.failurePresent) return evidence;
  }
  return { failurePresent: false, requestId: null };
}

/** Structural fetch type for injected transports: identical to `typeof
 *  fetch` without re-declaring the platform overloads, so test mocks can be
 *  built with `vi.fn` without unsafe assertions. */
export type KeywordPlannerFetch = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => Promise<Response>;

export type KeywordPlannerClientOptions = {
  fetchFn?: KeywordPlannerFetch;
  /** Default 30_000ms. */
  timeoutMs?: number;
};

export class KeywordPlannerClient {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: KeywordPlannerClientOptions = {}) {
    this.fetchFn =
      options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  /** Explicit manual connection verification ONLY (one GET-equivalent op). */
  async verifyCustomerAccount(input: {
    customerId: string;
    loginCustomerId: string | null;
    accessToken: string;
    signal?: AbortSignal;
  }): Promise<KeywordPlannerCustomerRow> {
    const result = await this.dispatch(
      `/v26/customers/${input.customerId}/googleAds:search`,
      { query: KEYWORD_PLANNER_CUSTOMER_VERIFICATION_QUERY },
      input,
    );
    const page = searchResultPageSchema.safeParse(result.rawJson);
    const firstRow = page.success ? page.data.results?.[0] : undefined;
    const parsed = customerRowSchema.safeParse(firstRow ?? {});
    const customer = parsed.success ? parsed.data.customer : undefined;
    if (!customer) {
      // Google answered (2xx) with an empty row set: the operation was
      // dispatched and consumed, never ambiguous or released.
      throw new KeywordPlannerValidationError(
        "No accessible customer row was returned for this account.",
        {
          status: result.status,
          billingOutcome: "consumed",
          googleRequestId: result.googleRequestId,
          durationMs: result.durationMs,
        },
      );
    }
    return {
      id: customer.id,
      descriptiveName: customer.descriptiveName ?? null,
      currencyCode: customer.currencyCode ?? null,
      timeZone: customer.timeZone ?? null,
      testAccount: customer.testAccount ?? false,
      manager: customer.manager ?? false,
    };
  }

  async generateKeywordHistoricalMetrics(input: {
    customerId: string;
    loginCustomerId: string | null;
    accessToken: string;
    body: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<KeywordPlannerUpstreamResult> {
    return this.dispatch(
      `/v26/customers/${input.customerId}:generateKeywordHistoricalMetrics`,
      input.body,
      input,
    );
  }

  /** Single dispatch seam: headers policy, endpoint allowlist, timeout and
   *  evidence-based billing classification live here so call sites cannot
   *  drift. Pre-dispatch guards throw with `billingOutcome: "released"` —
   *  no network request was ever sent. Everything after `fetchFn` is
   *  classified by upstream evidence. */
  private async dispatch(
    path: string,
    body: Record<string, unknown>,
    input: {
      accessToken: string;
      loginCustomerId: string | null;
      signal?: AbortSignal;
    },
  ): Promise<KeywordPlannerUpstreamResult> {
    // ----- Proven pre-dispatch guards (billingOutcome: "released") -----
    if (import.meta.env.VITE_E2E_KEYWORD_FIXTURES === "1") {
      // Fail closed during browser E2E runs: no accidental live Ads traffic.
      throw new KeywordPlannerValidationError(
        "Google Ads Keyword Planner transport is disabled in E2E mode.",
        { billingOutcome: "released" },
      );
    }
    assertAllowedEndpoint(path);
    if (!/^\d{10}$/.test(input.loginCustomerId ?? "")) {
      if (input.loginCustomerId !== null) {
        throw new KeywordPlannerValidationError(
          "login-customer-id must be 10 digits.",
          { billingOutcome: "released" },
        );
      }
    }
    if (input.signal?.aborted === true) {
      // Caller aborted BEFORE any fetch was made: nothing was dispatched.
      throw new KeywordPlannerError(
        "Keyword Planner request was aborted before dispatch; nothing was sent.",
        { billingOutcome: "released" },
      );
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "application/json",
      // NB: intentionally NO developer-token (sunset 2026-09-09).
    };
    if (input.loginCustomerId !== null) {
      headers["login-customer-id"] = input.loginCustomerId;
    }

    // ----- Dispatch (exactly one attempt, zero retries, timeout + caller abort) -----
    const startedAt = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const callerSignal = input.signal;
    const onCallerAbort = () => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
    let response: Response;
    try {
      const fetchFn = this.fetchFn;
      response = await fetchFn(`${KEYWORD_PLANNER_API_BASE_URL}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error: unknown) {
      // Abort/timeout/network errors after dispatch began: the operation may
      // have reached Google — conservative worst-case hold, never released.
      const evidence: KeywordPlannerErrorOptions = {
        billingOutcome: "uncertain",
        durationMs: Date.now() - startedAt,
        googleRequestId: null,
      };
      if (
        controller.signal.aborted ||
        (error instanceof Error && error.name === "AbortError")
      ) {
        throw new KeywordPlannerError(
          "Keyword Planner request timed out; the upstream outcome is unknown.",
          evidence,
        );
      }
      throw new KeywordPlannerError(
        "Keyword Planner network failure; the upstream outcome is unknown.",
        { ...evidence, cause: error },
      );
    } finally {
      clearTimeout(timeout);
      if (callerSignal)
        callerSignal.removeEventListener("abort", onCallerAbort);
    }
    const durationMs = Date.now() - startedAt;
    const requestHeaderId = response.headers.get("request-id");
    const googleRequestId =
      requestHeaderId !== null && requestHeaderId.trim() !== ""
        ? requestHeaderId.trim()
        : null;

    if (response.status >= 200 && response.status < 300) {
      let rawJson: unknown = null;
      const text = await response.text();
      if (text !== "") {
        try {
          rawJson = emptyBodySchema.parse(JSON.parse(text));
        } catch {
          // 2xx with a broken body: Google clearly dispatched and answered
          // the operation — consumed (deterministic local contract failure).
          throw new KeywordPlannerValidationError(
            "Keyword Planner response body is not valid JSON.",
            {
              status: response.status,
              billingOutcome: "consumed",
              googleRequestId,
              durationMs,
            },
          );
        }
      }
      return {
        rawJson,
        status: response.status,
        providerTimestamp: new Date().toISOString(),
        googleRequestId,
        durationMs,
      };
    }

    // ----- Non-2xx: read and classify the response body safely -----
    let googleAdsFailure: GoogleAdsFailureEvidence = {
      failurePresent: false,
      requestId: null,
    };
    try {
      const text = await response.text();
      if (text !== "") {
        try {
          googleAdsFailure = evaluateGoogleAdsFailureEvidence(JSON.parse(text));
        } catch {
          // Non-JSON 4xx body: header evidence governs.
        }
      }
    } catch {
      // Body unreadable: fall back to header evidence only.
    }
    const evidence: KeywordPlannerErrorOptions = {
      status: response.status,
      googleRequestId: googleAdsFailure.requestId ?? googleRequestId,
      durationMs,
    };
    if (response.status === 429 || response.status >= 500) {
      // 429/5xx can only commit with a GoogleAdsFailure body (structured
      // proof Google Ads processed the operation). A bare `request-id`
      // header on 429/5xx is insufficient evidence: worst-case hold.
      evidence.billingOutcome = googleAdsFailure.failurePresent
        ? "consumed"
        : "uncertain";
    } else if (googleAdsFailure.failurePresent || googleRequestId !== null) {
      // Google Ads API processed the 4xx operation → commit.
      evidence.billingOutcome = "consumed";
    } else {
      // 4xx with no proof either way: worst-case hold.
      evidence.billingOutcome = "uncertain";
    }

    if (response.status === 429) {
      throw new KeywordPlannerQuotaError(
        "Keyword Planner upstream returned 429; outcome unknown, no retry.",
        evidence,
      );
    }
    if (response.status >= 500) {
      throw new KeywordPlannerError(
        `Keyword Planner upstream returned ${response.status}; outcome unknown, no retry.`,
        evidence,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new KeywordPlannerAuthError(
        "Keyword Planner request was rejected (authentication/authorization).",
        evidence,
      );
    }
    if (response.status === 400 || response.status === 404) {
      throw new KeywordPlannerValidationError(
        "Keyword Planner request was rejected by the API (client error).",
        evidence,
      );
    }
    throw new KeywordPlannerError(
      `Keyword Planner upstream returned HTTP ${response.status}.`,
      evidence,
    );
  }
}

/** Exposed for tests and callers deciding how to settle a reservation from
 *  the evidence carried on a thrown {@link KeywordPlannerError}. */

export { evaluateGoogleAdsFailureEvidence };
export type { KeywordPlannerErrorOptions };
