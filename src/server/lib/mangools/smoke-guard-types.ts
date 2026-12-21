import type { SerpUrlKind } from "@/server/lib/keyword-difficulty/url-normalizer";
import type {
  MangoolsCompetitorMetric,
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

export const MANGOOLS_GUARD_HOST = "api.mangools.com";
/** The ONLY allowed endpoints (canonical absolute paths incl. /v3). */
export const MANGOOLS_GUARD_PATHS = {
  auth: "/v3/kwfinder/requests",
  limits: "/v3/kwfinder/limits",
  serp: "/v3/kwfinder/serps",
} as const;
export type MangoolsStageAGuardCategory = keyof typeof MANGOOLS_GUARD_PATHS;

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

export const AUTHORITY_METRIC_KEYS = [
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
