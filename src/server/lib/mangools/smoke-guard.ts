import {
  normalizeUrlEvidenceKey,
  type SerpUrlKind,
} from "@/server/lib/keyword-difficulty/url-normalizer";
import { resolveMangoolsMarket, resolveMangoolsPlatformId } from "./markets";
import type {
  MangoolsCompetitorMetric,
  MangoolsMarketConfig,
  MangoolsPlatform,
  MangoolsSerpMetadataState,
  MangoolsSerpMetadataStatus,
} from "./types";

/** Hard HTTP budget for the Phase 3C Stage A single-lookup live smoke. */
export const MANGOOLS_STAGE_A_HTTP_LIMITS = {
  maxTotalRequests: 5,
  maxAuthRequests: 1,
  maxLimitsRequests: 3,
  maxSerpRequests: 1,
  maxRetries: 0,
} as const;

const MANGOOLS_GUARD_HOST = "api.mangools.com";
/** The ONLY allowed endpoints (canonical absolute paths incl. /v3). */
const MANGOOLS_GUARD_PATHS = {
  auth: "/v3/kwfinder/requests",
  limits: "/v3/kwfinder/limits",
  serp: "/v3/kwfinder/serps",
} as const;
type MangoolsStageAGuardCategory = keyof typeof MANGOOLS_GUARD_PATHS;

export type MangoolsStageATraceEntry = {
  readonly index: number;
  readonly stage: "pre_dispatch_guard_blocked" | "upstream_dispatched";
  /** null = the attempt was blocked before an endpoint could be resolved. */
  readonly category: MangoolsStageAGuardCategory | null;
  readonly origFetchInvoked: boolean;
  /** reason/method/path may be null when the request never became parseable. */
  readonly reason: string | null;
  readonly method: string | null;
  readonly path: string | null;
  /** Query string with sensitive parameter values redacted; never secrets. */
  readonly sanitizedQuery: string | null;
  readonly httpStatus: number | null;
  readonly durationMs: number | null;
};

export type MangoolsStageACounts = {
  total: number;
  auth: number;
  limits: number;
  serp: number;
  blockedPreDispatch: number;
};

/** Per-rank timestamp scalars retained from a transient SERP payload inspection. */
export type MangoolsRawItemTimestampMeta = {
  rank: number | null;
  url: string | null;
  mozTs: number | null;
  majesticTs: number | null;
  rankTs: number | null;
  fbTs: number | null;
};

export type MangoolsSerpMetadataFieldName =
  | "searchIntent"
  | "serpFeatures"
  | "serpFeaturesImpact"
  | "contentTypes"
  | "kwOpps"
  | "totalResults";

export type MangoolsSerpMetadataLevelState = {
  camelCase: MangoolsSerpMetadataState;
  snakeCase: MangoolsSerpMetadataState;
};

/** Transient structure audit of one metadata field across response levels. */
export type MangoolsSerpMetadataFieldStructureReport = {
  field: MangoolsSerpMetadataFieldName;
  topLevel: MangoolsSerpMetadataLevelState;
  data: MangoolsSerpMetadataLevelState;
  serp: MangoolsSerpMetadataLevelState;
  /** Which response level wins under top-level-first precedence. */
  precedence: "top_level" | "data" | "serp" | "none";
  topLevelOverridesNested: boolean;
};

export type MangoolsSerpMetadataStructureReport = {
  /** Invariant: the raw provider payload is never retained by the guard. */
  rawPayloadRetained: false;
  fields: MangoolsSerpMetadataFieldStructureReport[];
  /** Resolved top-level-first states, mirroring the client parser contract. */
  serpMetadataStatus: MangoolsSerpMetadataStatus;
};

export type MangoolsStageAGuardOptions = {
  expectedKeyword: string;
  locationCode: number;
  languageCode?: string;
  platform?: MangoolsPlatform;
  /** Transport used for dispatched attempts; defaults to the ambient fetch. */
  baseFetch?: typeof fetch;
};

export type MangoolsStageAGuard = {
  fetch: typeof fetch;
  getTrace(): MangoolsStageATraceEntry[];
  getCounts(): MangoolsStageACounts;
  getMetadataStructureReport(): MangoolsSerpMetadataStructureReport | null;
  getRawItemTimestamps(): MangoolsRawItemTimestampMeta[];
  /** Locks the guard: every later HTTP attempt is blocked pre-dispatch. */
  lock(): void;
};

const SENSITIVE_QUERY_KEY_RE =
  /^(api[_-]?key|apikey|key|token|access[_-]?token|refresh[_-]?token|auth|secret|password|passwd|sig|signature|session|session[_-]?id|cookie)$/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function recordOrNull(value: unknown): Record<string, unknown> | null {
  return isPlainRecord(value) ? value : null;
}
function numericOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function classifyRecordValue(
  value: Record<string, unknown>,
): MangoolsSerpMetadataState {
  return Object.keys(value).length === 0 ? "empty" : "present";
}
function classifyStringArrayValue(raw: unknown[]): MangoolsSerpMetadataState {
  if (raw.length === 0) return "empty";
  if (!raw.every((entry) => typeof entry === "string")) return "unknown_shape";
  return raw.some((entry) => entry.trim().length > 0) ? "present" : "empty";
}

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

/** Conservative per-field classification mirroring the client normalizers. */
function classifyMetadataValue(
  field: MangoolsSerpMetadataFieldName,
  value: unknown,
): MangoolsSerpMetadataState {
  if (value === null) return "null";
  switch (field) {
    case "totalResults":
      return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? "present"
        : "unknown_shape";
    case "serpFeaturesImpact":
      if (typeof value === "number")
        return Number.isFinite(value) ? "present" : "unknown_shape";
      return isPlainRecord(value)
        ? classifyRecordValue(value)
        : "unknown_shape";
    case "serpFeatures":
      return Array.isArray(value)
        ? classifyStringArrayValue(value)
        : "unknown_shape";
    case "contentTypes":
      if (Array.isArray(value)) return classifyStringArrayValue(value);
      return isPlainRecord(value)
        ? classifyRecordValue(value)
        : "unknown_shape";
    case "kwOpps":
      if (Array.isArray(value)) {
        if (value.length === 0) return "empty";
        const serializable = value.every(
          (entry) => !Array.isArray(entry) && typeof entry !== "function",
        );
        return serializable ? "present" : "unknown_shape";
      }
      return isPlainRecord(value)
        ? classifyRecordValue(value)
        : "unknown_shape";
    case "searchIntent":
    default:
      if (typeof value === "string")
        return value.trim().length > 0 ? "present" : "empty";
      if (Array.isArray(value)) return classifyStringArrayValue(value);
      return isPlainRecord(value)
        ? classifyRecordValue(value)
        : "unknown_shape";
  }
}

const METADATA_KEYS: Array<{
  field: MangoolsSerpMetadataFieldName;
  camel: string;
  snake: string;
}> = [
  { field: "searchIntent", camel: "searchIntent", snake: "search_intent" },
  { field: "serpFeatures", camel: "serpFeatures", snake: "serp_features" },
  {
    field: "serpFeaturesImpact",
    camel: "serpFeaturesImpact",
    snake: "serp_features_impact",
  },
  { field: "contentTypes", camel: "contentTypes", snake: "content_types" },
  { field: "kwOpps", camel: "kwOpps", snake: "kw_opps" },
  { field: "totalResults", camel: "totalResults", snake: "total_results" },
];
function classifyKey(
  level: Record<string, unknown> | null,
  field: MangoolsSerpMetadataFieldName,
  key: string,
): MangoolsSerpMetadataState {
  if (!level || !Object.hasOwn(level, key) || level[key] === undefined)
    return "missing";
  return classifyMetadataValue(field, level[key]);
}

function resolveLevelState(
  state: MangoolsSerpMetadataLevelState,
): MangoolsSerpMetadataState {
  return state.camelCase !== "missing" ? state.camelCase : state.snakeCase;
}

/**
 * Builds the transient metadata structure report from the raw response payload.
 * NEVER retains the payload: only per-level states and timestamp scalars survive.
 * Precedence per field: response[camel|snake] -> response.data[camel|snake] ->
 * serp[camel|snake], with the raw.serp level falling back to raw.data.serp.
 */
export function analyzeMangoolsSerpRawPayload(raw: unknown): {
  metadataStructureReport: MangoolsSerpMetadataStructureReport | null;
  rawItemTimestamps: MangoolsRawItemTimestampMeta[];
} {
  if (!isPlainRecord(raw))
    return { metadataStructureReport: null, rawItemTimestamps: [] };
  const data = recordOrNull(raw.data);
  const serp =
    recordOrNull(raw.serp) ?? (data ? recordOrNull(data.serp) : null);
  const levelStates = (
    [raw, data, serp] as Array<Record<string, unknown> | null>
  ).map((level) =>
    METADATA_KEYS.map(({ field, camel, snake }) => ({
      camelCase: classifyKey(level, field, camel),
      snakeCase: classifyKey(level, field, snake),
    })),
  );
  const fields: MangoolsSerpMetadataFieldStructureReport[] = [];
  const serpMetadataStatus: MangoolsSerpMetadataStatus = {};
  for (let fieldIndex = 0; fieldIndex < METADATA_KEYS.length; fieldIndex += 1) {
    const field = METADATA_KEYS[fieldIndex].field;
    const perLevel = levelStates.map((level) =>
      resolveLevelState(level[fieldIndex]),
    );
    const winnerIndex = perLevel.findIndex((state) => state !== "missing");
    fields.push({
      field,
      topLevel: levelStates[0][fieldIndex],
      data: levelStates[1][fieldIndex],
      serp: levelStates[2][fieldIndex],
      precedence:
        winnerIndex === -1
          ? "none"
          : (["top_level", "data", "serp"] as const)[winnerIndex],
      topLevelOverridesNested:
        perLevel[0] !== "missing" &&
        (perLevel[1] !== "missing" || perLevel[2] !== "missing"),
    });
    serpMetadataStatus[field] =
      winnerIndex === -1 ? "missing" : perLevel[winnerIndex];
  }
  return {
    metadataStructureReport: {
      rawPayloadRetained: false,
      fields,
      serpMetadataStatus,
    },
    rawItemTimestamps: extractRawItemTimestamps(serp),
  };
}

/** Extract scalar per-rank timestamp metadata transiently (never the payload). */
function extractRawItemTimestamps(
  serp: Record<string, unknown> | null,
): MangoolsRawItemTimestampMeta[] {
  if (!serp) return [];
  const items =
    Array.isArray(serp.items) && serp.items.length > 0
      ? serp.items
      : serp.results;
  if (!Array.isArray(items)) return [];
  const childTs = (
    parent: Record<string, unknown>,
    key: string,
  ): number | null => {
    const record = recordOrNull(parent[key]);
    return record ? numericOrNull(record.ts) : null;
  };
  const timestamps: MangoolsRawItemTimestampMeta[] = [];
  for (const item of items) {
    const record = recordOrNull(item);
    if (!record) continue;
    const m = recordOrNull(record.m);
    timestamps.push({
      rank: numericOrNull(record.rank),
      url: typeof record.url === "string" ? record.url : null,
      mozTs: m ? childTs(m, "moz") : null,
      majesticTs: m ? childTs(m, "majestic") : null,
      rankTs: m ? childTs(m, "rank") : null,
      fbTs: m ? childTs(m, "fb") : null,
    });
  }
  return timestamps;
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

// ================= Organic authority evidence analysis =================

const AUTHORITY_METRIC_KEYS = [
  "pa",
  "da",
  "lps",
  "links",
  "refDomains",
  "refIps",
  "tf",
  "cf",
] as const;
export type MangoolsAuthorityMetricKey = (typeof AUTHORITY_METRIC_KEYS)[number];

export type MangoolsOrganicAuthorityScope =
  | "url"
  | "domain_or_uncertain_scope"
  | "missing_or_invalid";

export type MangoolsOrganicAuthorityRow = Pick<
  MangoolsCompetitorMetric,
  "rank" | "url" | "domain" | "metricTimestamps"
> & {
  canonicalUrl: string | null;
  urlKind: SerpUrlKind;
  authorityScope: MangoolsOrganicAuthorityScope;
} & Pick<MangoolsCompetitorMetric, MangoolsAuthorityMetricKey>;

export type MangoolsOrganicAuthorityEvidenceAnalysis = {
  rows: MangoolsOrganicAuthorityRow[];
  rawItemTimestamps: MangoolsRawItemTimestampMeta[] | null;
  summary: {
    organicRowCount: number;
    uniqueCanonicalUrlCount: number;
    duplicateUrlCount: number;
    specificPageUrlCount: number;
    rootUrlCount: number;
    missingOrInvalidUrlCount: number;
    specificPageCoverage: Record<
      MangoolsAuthorityMetricKey,
      { nonNullCount: number; zeroCount: number }
    >;
    rootUrlCoverage: Record<
      MangoolsAuthorityMetricKey,
      { nonNullCount: number; zeroCount: number }
    >;
  };
};

const AUTHORITY_SCOPE_BY_URL_KIND = {
  specific_page_url: "url",
  root_url: "domain_or_uncertain_scope",
  missing_or_invalid: "missing_or_invalid",
} as const satisfies Record<SerpUrlKind, MangoolsOrganicAuthorityScope>;

/**
 * Classifies organic SERP rows into URL-authority scopes (Phase 2C Part 2):
 * exact-page URLs are true URL-level authority evidence; host-root URLs only
 * authorize domain-level/uncertain claims and are never page authority.
 * Numeric `0` is preserved distinct from `null` everywhere.
 */
export function analyzeOrganicAuthorityEvidence(
  competitorMetrics: MangoolsCompetitorMetric[],
  rawItemTimestamps?: MangoolsRawItemTimestampMeta[],
): MangoolsOrganicAuthorityEvidenceAnalysis {
  const rows: MangoolsOrganicAuthorityRow[] = competitorMetrics.map((item) => {
    const normalized = normalizeUrlEvidenceKey(item.url);
    return {
      rank: item.rank,
      url: item.url,
      canonicalUrl: normalized.valid ? normalized.canonicalUrl : null,
      domain: item.domain,
      urlKind: normalized.urlKind,
      authorityScope: AUTHORITY_SCOPE_BY_URL_KIND[normalized.urlKind],
      pa: item.pa ?? null,
      da: item.da ?? null,
      lps: item.lps ?? null,
      links: item.links ?? null,
      refDomains: item.refDomains ?? null,
      refIps: item.refIps ?? null,
      tf: item.tf ?? null,
      cf: item.cf ?? null,
      metricTimestamps: item.metricTimestamps ?? null,
    };
  });
  const uniqueUrls = new Set<string>();
  for (const row of rows) {
    if (row.canonicalUrl !== null) uniqueUrls.add(row.canonicalUrl);
  }
  return {
    rows,
    rawItemTimestamps: rawItemTimestamps
      ? rawItemTimestamps.map((entry) => ({ ...entry }))
      : null,
    summary: {
      organicRowCount: rows.length,
      uniqueCanonicalUrlCount: uniqueUrls.size,
      duplicateUrlCount: rows.length - uniqueUrls.size,
      specificPageUrlCount: rows.filter(
        (row) => row.urlKind === "specific_page_url",
      ).length,
      rootUrlCount: rows.filter((row) => row.urlKind === "root_url").length,
      missingOrInvalidUrlCount: rows.filter(
        (row) => row.urlKind === "missing_or_invalid",
      ).length,
      specificPageCoverage: buildCoverage(rows, "specific_page_url"),
      rootUrlCoverage: buildCoverage(rows, "root_url"),
    },
  };
}

function buildCoverage(
  rows: MangoolsOrganicAuthorityRow[],
  urlKind: SerpUrlKind,
): Record<
  MangoolsAuthorityMetricKey,
  { nonNullCount: number; zeroCount: number }
> {
  const scoped = rows.filter((row) => row.urlKind === urlKind);
  const countMetric = (key: MangoolsAuthorityMetricKey) => ({
    nonNullCount: scoped.filter((r) => r[key] !== null).length,
    zeroCount: scoped.filter((r) => r[key] === 0).length,
  });
  return {
    pa: countMetric("pa"),
    da: countMetric("da"),
    lps: countMetric("lps"),
    links: countMetric("links"),
    refDomains: countMetric("refDomains"),
    refIps: countMetric("refIps"),
    tf: countMetric("tf"),
    cf: countMetric("cf"),
  };
}
