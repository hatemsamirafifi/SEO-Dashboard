import { resolveMangoolsMarket, resolveMangoolsPlatformId } from "./markets";
import {
  analyzeMangoolsSerpRawPayload,
  analyzeOrganicAuthorityEvidence,
} from "./smoke-guard-analysis";
import {
  MANGOOLS_GUARD_HOST,
  MANGOOLS_GUARD_PATHS,
  MANGOOLS_STAGE_A_HTTP_LIMITS,
  type MangoolsAuthorityMetricKey,
  type MangoolsOrganicAuthorityEvidenceAnalysis,
  type MangoolsOrganicAuthorityRow,
  type MangoolsOrganicAuthorityScope,
  type MangoolsRawItemTimestampMeta,
  type MangoolsSerpMetadataFieldName,
  type MangoolsSerpMetadataFieldStructureReport,
  type MangoolsSerpMetadataLevelState,
  type MangoolsSerpMetadataStructureReport,
  type MangoolsStageACounts,
  type MangoolsStageAGuard,
  type MangoolsStageAGuardCategory,
  type MangoolsStageAGuardOptions,
  type MangoolsStageATraceEntry,
} from "./smoke-guard-types";
import type { MangoolsMarketConfig } from "./types";

export {
  analyzeMangoolsSerpRawPayload,
  analyzeOrganicAuthorityEvidence,
  MANGOOLS_STAGE_A_HTTP_LIMITS,
  type MangoolsAuthorityMetricKey,
  type MangoolsOrganicAuthorityEvidenceAnalysis,
  type MangoolsOrganicAuthorityRow,
  type MangoolsOrganicAuthorityScope,
  type MangoolsRawItemTimestampMeta,
  type MangoolsSerpMetadataFieldName,
  type MangoolsSerpMetadataFieldStructureReport,
  type MangoolsSerpMetadataLevelState,
  type MangoolsSerpMetadataStructureReport,
  type MangoolsStageACounts,
  type MangoolsStageAGuard,
  type MangoolsStageAGuardOptions,
  type MangoolsStageATraceEntry,
};

const SENSITIVE_QUERY_KEY_RE =
  /^(api[_-]?key|apikey|key|token|access[_-]?token|refresh[_-]?token|auth|secret|password|passwd|sig|signature|session|session[_-]?id|cookie)$/i;

function sanitizeQueryString(rawQuery: string | null): string | null {
  if (!rawQuery) return null;
  const parts: string[] = [];
  for (const pair of rawQuery.replace(/^\?/, "").split("&")) {
    if (!pair) continue;
    const separator = pair.indexOf("=");
    const key = separator === -1 ? pair : pair.slice(0, separator);
    parts.push(
      `${key}${SENSITIVE_QUERY_KEY_RE.test(key) ? "=REDACTED" : pair.slice(separator)}`,
    );
  }
  const joined = parts.join("&");
  return joined.length === 0
    ? null
    : joined.length > 240
      ? `${joined.slice(0, 240)}…`
      : joined;
}

const GUARD_CATEGORY_CONFIG = {
  auth: {
    path: MANGOOLS_GUARD_PATHS.auth,
    countKey: "auth",
    capKey: "maxAuthRequests",
  },
  limits: {
    path: MANGOOLS_GUARD_PATHS.limits,
    countKey: "limits",
    capKey: "maxLimitsRequests",
  },
  serp: {
    path: MANGOOLS_GUARD_PATHS.serp,
    countKey: "serp",
    capKey: "maxSerpRequests",
  },
} as const;

/**
 * Exact `/v3/kwfinder/serps` query validation against the canonical five
 * parameters derived from `markets.ts` + the expected keyword — nothing more.
 */
function findSerpsQueryFailure(
  searchParams: URLSearchParams,
  expectedKeyword: string,
  market: MangoolsMarketConfig,
  platformId: number,
): string | null {
  const expected = new Map<string, string>([
    ["kw", expectedKeyword],
    ["location_id", String(market.locationId)],
    ["language_id", String(market.languageId)],
    ["platform_id", String(platformId)],
    ["page", "0"],
  ]);
  for (const key of searchParams.keys()) {
    if (!expected.has(key)) return `unexpected_query_parameter:${key}`;
  }
  for (const [key, expectedValue] of expected) {
    const actual = searchParams.get(key);
    if (actual === null) return `missing_query_parameter:${key}`;
    if (actual !== expectedValue) return `mismatched_query_parameter:${key}`;
  }
  return null;
}

function describeIncomingRequest(
  input: unknown,
  init?: RequestInit,
): { method: string; url: string } | null {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input instanceof Request
          ? input.url
          : null;
  if (url === null) return null;
  return {
    url,
    method: (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase(),
  };
}
function safeParseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}
function resolveGuardCategory(
  path: string | null,
): MangoolsStageAGuardCategory | null {
  for (const category of ["auth", "limits", "serp"] as const) {
    if (path === GUARD_CATEGORY_CONFIG[category].path) return category;
  }
  return null;
}

/**
 * Creates the Stage A guarded fetch around a single authorized lookup:
 * canonical market/platform resolution via `markets.ts` (zero duplicated
 * tables), exact endpoint/parameter validation, hard caps, a zero-retries
 * invariant (any upstream failure blocks all further dispatches), and a
 * transient serps payload inspection (metadata structure + per-rank
 * timestamps) that never retains the raw payload. The caller MUST invoke
 * `lock()` immediately after the lookup to forbid every later HTTP attempt.
 */
export function createMangoolsStageAGuardFetch(
  options: MangoolsStageAGuardOptions,
): MangoolsStageAGuard {
  const market: MangoolsMarketConfig = resolveMangoolsMarket(
    options.locationCode,
    options.languageCode ?? "ar",
  );
  const platformId = resolveMangoolsPlatformId(options.platform ?? "desktop");
  const expectedKeyword = options.expectedKeyword.trim();
  const baseFetch: typeof fetch =
    options.baseFetch ?? ((input, init) => fetch(input, init));

  const trace: MangoolsStageATraceEntry[] = [];
  const counts: MangoolsStageACounts = {
    total: 0,
    auth: 0,
    limits: 0,
    serp: 0,
    blockedPreDispatch: 0,
  };
  let locked = false;
  let upstreamFailureSeen = false;
  let metadataReport: MangoolsSerpMetadataStructureReport | null = null;
  let rawItemTimestamps: MangoolsRawItemTimestampMeta[] = [];

  const guardedFetch: typeof fetch = async (input, init) => {
    const described = describeIncomingRequest(input, init);
    const url = described ? safeParseUrl(described.url) : null;
    const category = url ? resolveGuardCategory(url.pathname) : null;
    const pushEntry = (
      stage: MangoolsStageATraceEntry["stage"],
      origFetchInvoked: boolean,
      reason: string | null,
      httpStatus: number | null,
      durationMs: number | null,
    ): void => {
      trace.push({
        index: trace.length,
        category,
        method: described?.method ?? null,
        path: url?.pathname ?? null,
        sanitizedQuery: url ? sanitizeQueryString(url.search) : null,
        stage,
        origFetchInvoked,
        reason,
        httpStatus,
        durationMs,
      });
    };
    const block = (reason: string): Error => {
      counts.blockedPreDispatch += 1;
      pushEntry("pre_dispatch_guard_blocked", false, reason, null, null);
      return new Error(
        `STAGE-A GUARD BLOCKED (blocked #${counts.blockedPreDispatch}, ${reason}) for ${described?.method ?? "unknown method"} ${url?.pathname ?? "unknown path"}`,
      );
    };

    if (locked) throw block("guard_locked");
    if (upstreamFailureSeen)
      throw block("zero_retries: prior upstream request failed");
    if (!described || !url) throw block("unparseable_request");
    if (!category) throw block(`endpoint_not_allowed:${url.pathname}`);
    if (url.protocol !== "https:" || url.host !== MANGOOLS_GUARD_HOST) {
      throw block(`disallowed_origin:${url.protocol}//${url.host}`);
    }
    if (described.method !== "GET")
      throw block(`method_not_allowed:${described.method}`);
    if (counts.total >= MANGOOLS_STAGE_A_HTTP_LIMITS.maxTotalRequests)
      throw block("total_request_cap_exhausted");
    const categoryConfig = GUARD_CATEGORY_CONFIG[category];
    if (
      counts[categoryConfig.countKey] >=
      MANGOOLS_STAGE_A_HTTP_LIMITS[categoryConfig.capKey]
    )
      throw block(`${category}_request_cap_exhausted`);
    const serpParamFailure =
      category === "serp"
        ? findSerpsQueryFailure(
            url.searchParams,
            expectedKeyword,
            market,
            platformId,
          )
        : null;
    if (serpParamFailure) throw block(serpParamFailure);

    counts.total += 1;
    counts[categoryConfig.countKey] += 1;
    const startedAtMs = Date.now();
    let response: Response;
    try {
      response = await baseFetch(described.url, init);
    } catch (err) {
      upstreamFailureSeen = true;
      pushEntry(
        "upstream_dispatched",
        true,
        `upstream_error:${err instanceof Error ? err.name : "unknown_error"}`,
        null,
        Date.now() - startedAtMs,
      );
      throw err;
    }
    if (response.status < 200 || response.status > 299) {
      upstreamFailureSeen = true;
    } else if (category === "serp") {
      try {
        const inspected = analyzeMangoolsSerpRawPayload(
          await response.clone().json(),
        );
        metadataReport = inspected.metadataStructureReport;
        rawItemTimestamps = inspected.rawItemTimestamps;
      } catch {
        // Inspection failure leaves no report; the dispatched lookup stands.
      }
    }
    pushEntry(
      "upstream_dispatched",
      true,
      response.status >= 400 ? `upstream_http_${response.status}` : null,
      response.status,
      Date.now() - startedAtMs,
    );
    return response;
  };

  return {
    fetch: guardedFetch,
    getTrace: () => trace.map((entry) => ({ ...entry })),
    getCounts: () => ({ ...counts }),
    getMetadataStructureReport: () => metadataReport,
    getRawItemTimestamps: () =>
      rawItemTimestamps.map((entry) => ({ ...entry })),
    lock: () => {
      locked = true;
    },
  };
}
