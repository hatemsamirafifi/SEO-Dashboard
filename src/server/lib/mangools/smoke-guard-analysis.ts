import {
  normalizeUrlEvidenceKey,
  type SerpUrlKind,
} from "@/server/lib/keyword-difficulty/url-normalizer";
import type {
  MangoolsAuthorityMetricKey,
  MangoolsOrganicAuthorityEvidenceAnalysis,
  MangoolsOrganicAuthorityRow,
  MangoolsOrganicAuthorityScope,
  MangoolsRawItemTimestampMeta,
  MangoolsSerpMetadataFieldName,
  MangoolsSerpMetadataFieldStructureReport,
  MangoolsSerpMetadataLevelState,
  MangoolsSerpMetadataStructureReport,
} from "./smoke-guard-types";
import type {
  MangoolsCompetitorMetric,
  MangoolsSerpMetadataState,
  MangoolsSerpMetadataStatus,
} from "./types";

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

const AUTHORITY_SCOPE_BY_URL_KIND = {
  specific_page_url: "url",
  root_url: "domain_or_uncertain_scope",
  missing_or_invalid: "missing_or_invalid",
} as const satisfies Record<SerpUrlKind, MangoolsOrganicAuthorityScope>;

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
