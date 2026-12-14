/* eslint-disable eslint/max-lines */
import { z } from "zod";
import {
  KGR_QUERY_SEMANTICS_VERSION,
  buildAllintitleQuery,
  calculateKgr,
  locationCodeToCountryCode,
  type KgrClassification,
  type KgrStatus,
} from "@/shared/kgr";

/**
 * Deterministic, read-only tooling for importing the Phase KGR-1B Bright Data
 * pilot observations (`docs/kgr/phase-kgr-1b-brightdata-live-results.json`)
 * into the durable `kgr_allintitle_observations` store. Everything here is
 * pure: parsing, validation, market routing, and read-only KGR
 * recomputation. Storage writes live in
 * `KgrObservationRepository.upsertHistoricalObservationIfNewer` (app) and
 * `scripts/import-kgr-historical-observations.mjs` (CLI).
 */

/** Default operator targets: SMS (Egypt) and Hattrick Ksa (Saudi Arabia). */
export const DEFAULT_PROJECT_EG = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
export const DEFAULT_PROJECT_SA = "9012b88a-029b-47c3-82d3-3c076ffe13e0";

export const HISTORICAL_IMPORT_LAST_ATTEMPT_STATUS =
  "HISTORICAL_PILOT_IMPORT" as const;

/** Pilot document volumes expire with the observation cache (30 days). */
export const HISTORICAL_IMPORT_TTL_DAYS = 30;

const MARKET_LOCATION_CODES: Record<string, number> = {
  EG: 2818,
  SA: 2682,
};

const pilotResultSchema = z
  .object({
    id: z.string().min(1),
    keyword: z.string().min(1),
    market: z.string().min(1),
    locationCode: z.number(),
    query: z.string().min(1),
    http: z.number(),
    responseBytes: z.number(),
    allintitleCount: z.number().nullable(),
    generalQuery: z.string().nullable(),
    detectedQuery: z.string().nullable(),
    countryCode: z.string().nullable(),
    language: z.string().nullable(),
    volume: z.number().nullable().optional(),
    volumeTimestamp: z.string().nullable().optional(),
  })
  .passthrough();

const pilotDocumentSchema = z.object({
  kind: z.string().optional(),
  generatedAt: z.string().min(1),
  providerPilot: z.object({ results: z.array(z.unknown()) }).optional(),
  supplementalEndToEndPilot: z
    .object({ results: z.array(z.unknown()) })
    .optional(),
});

export type HistoricalPilotExclusionReason =
  | "MALFORMED_RESULT"
  | "HTTP_NOT_200"
  | "UNVERIFIED_EMPTY_HTTP_200"
  | "INVALID_ALLINTITLE_COUNT"
  | "OUTBOUND_QUERY_KEYWORD_MISMATCH"
  | "GENERAL_QUERY_MISMATCH"
  | "DETECTED_QUERY_MISMATCH"
  | "COUNTRY_LOCATION_MISMATCH";

export type HistoricalPilotExclusion = {
  id: string;
  keyword: string | null;
  reason: HistoricalPilotExclusionReason;
  detail: string;
};

export type HistoricalImportRow = {
  id: string;
  sourcePilot: "provider_pilot" | "supplemental_end_to_end_pilot";
  keyword: string;
  outboundQuery: string;
  countryCode: string;
  locationCode: number;
  languageCode: string;
  allintitleCount: number;
  provider: "brightdata";
  observedAt: string;
  expiresAt: string;
  confidence: "medium";
  validationStatus: "AVAILABLE";
  querySemanticsVersion: string;
  lastAttemptStatus: typeof HISTORICAL_IMPORT_LAST_ATTEMPT_STATUS;
  pilotVolume: number | null;
  pilotVolumeObservedAt: string | null;
};

export type RoutedHistoricalImportRow = HistoricalImportRow & {
  projectId: string;
};

export type ParsedHistoricalPilotDocument = {
  generatedAt: string;
  validObservations: HistoricalImportRow[];
  exclusions: HistoricalPilotExclusion[];
};

/** Normalizes `ar` / `ar-SA` / `ar-EG` to the project-configured base `ar`. */
export function normalizeHistoricalLanguageCode(
  language: string | null | undefined,
): string {
  const trimmed = language?.trim().toLowerCase() ?? "";
  if (!trimmed) return "";
  return trimmed.split("-")[0] ?? trimmed;
}

export function buildHistoricalExpiresAt(
  observedAt: string,
  ttlDays = HISTORICAL_IMPORT_TTL_DAYS,
): string {
  const parsed = Date.parse(observedAt);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid historical observation timestamp: ${observedAt}`);
  }
  return new Date(parsed + ttlDays * 86_400_000).toISOString();
}

function exclude(
  id: string,
  keyword: string | null,
  reason: HistoricalPilotExclusionReason,
  detail: string,
): HistoricalPilotExclusion {
  return { id, keyword, reason, detail };
}

function validatePilotResult(
  raw: unknown,
  sourcePilot: HistoricalImportRow["sourcePilot"],
  generatedAt: string,
): { row: HistoricalImportRow } | { exclusion: HistoricalPilotExclusion } {
  const parsed = pilotResultSchema.safeParse(raw);
  if (!parsed.success) {
    const rawId =
      typeof raw === "object" &&
      raw !== null &&
      "id" in raw &&
      typeof raw.id === "string"
        ? raw.id
        : "unknown";
    return {
      exclusion: exclude(
        rawId,
        null,
        "MALFORMED_RESULT",
        "Result object failed schema validation.",
      ),
    };
  }
  const result = parsed.data;
  const marketCode = result.market.trim().toUpperCase();

  if (result.http !== 200) {
    return {
      exclusion: exclude(
        result.id,
        result.keyword,
        "HTTP_NOT_200",
        `HTTP ${result.http}`,
      ),
    };
  }
  // Empty 0-byte HTTP 200 bodies were never coerced to 0 and stay excluded.
  if (!(result.responseBytes > 0)) {
    return {
      exclusion: exclude(
        result.id,
        result.keyword,
        "UNVERIFIED_EMPTY_HTTP_200",
        `Empty ${result.responseBytes}-byte body with allintitleCount ${result.allintitleCount}`,
      ),
    };
  }
  if (
    result.allintitleCount === null ||
    !Number.isFinite(result.allintitleCount) ||
    !Number.isInteger(result.allintitleCount) ||
    result.allintitleCount < 0 ||
    !Number.isSafeInteger(result.allintitleCount)
  ) {
    return {
      exclusion: exclude(
        result.id,
        result.keyword,
        "INVALID_ALLINTITLE_COUNT",
        `allintitleCount is not a finite non-negative integer (${String(result.allintitleCount)})`,
      ),
    };
  }
  if (result.generalQuery !== result.query) {
    return {
      exclusion: exclude(
        result.id,
        result.keyword,
        "GENERAL_QUERY_MISMATCH",
        `generalQuery "${result.generalQuery}" !== query "${result.query}"`,
      ),
    };
  }
  if (result.detectedQuery !== result.query) {
    return {
      exclusion: exclude(
        result.id,
        result.keyword,
        "DETECTED_QUERY_MISMATCH",
        `detectedQuery "${result.detectedQuery}" !== query "${result.query}"`,
      ),
    };
  }
  const expectedOutboundQuery = buildAllintitleQuery(result.keyword);
  if (result.query !== expectedOutboundQuery) {
    return {
      exclusion: exclude(
        result.id,
        result.keyword,
        "OUTBOUND_QUERY_KEYWORD_MISMATCH",
        `query "${result.query}" !== allintitle form of keyword "${expectedOutboundQuery}"`,
      ),
    };
  }
  const expectedLocationCode = MARKET_LOCATION_CODES[marketCode];
  if (expectedLocationCode === undefined) {
    return {
      exclusion: exclude(
        result.id,
        result.keyword,
        "COUNTRY_LOCATION_MISMATCH",
        `Unsupported market "${result.market}"`,
      ),
    };
  }
  if (result.locationCode !== expectedLocationCode) {
    return {
      exclusion: exclude(
        result.id,
        result.keyword,
        "COUNTRY_LOCATION_MISMATCH",
        `Market ${marketCode} expects locationCode ${expectedLocationCode}, got ${result.locationCode}`,
      ),
    };
  }

  const normalizedLanguage = normalizeHistoricalLanguageCode(result.language);
  if (!normalizedLanguage) {
    return {
      exclusion: exclude(
        result.id,
        result.keyword,
        "COUNTRY_LOCATION_MISMATCH",
        "Missing observed language metadata",
      ),
    };
  }

  return {
    row: {
      id: result.id,
      sourcePilot,
      keyword: result.keyword.normalize("NFC").trim(),
      outboundQuery: result.query,
      countryCode: marketCode.toLowerCase(),
      locationCode: result.locationCode,
      languageCode: normalizedLanguage,
      allintitleCount: result.allintitleCount,
      provider: "brightdata",
      observedAt: generatedAt,
      expiresAt: buildHistoricalExpiresAt(generatedAt),
      confidence: "medium",
      validationStatus: "AVAILABLE",
      querySemanticsVersion: KGR_QUERY_SEMANTICS_VERSION,
      lastAttemptStatus: HISTORICAL_IMPORT_LAST_ATTEMPT_STATUS,
      pilotVolume:
        result.volume != null && Number.isFinite(result.volume)
          ? result.volume
          : null,
      pilotVolumeObservedAt: result.volumeTimestamp ?? null,
    },
  };
}

/**
 * Parses and validates the Phase KGR-1B Bright Data pilot document. Inspects
 * BOTH `providerPilot.results` (6 observations) and
 * `supplementalEndToEndPilot.results` (3 observations) under a strict
 * eligibility gate; `supp-eg-3` (0-byte empty HTTP 200, `allintitleCount:
 * null`) is excluded with reason `UNVERIFIED_EMPTY_HTTP_200`.
 */
export function parseHistoricalPilotDocument(
  raw: unknown,
): ParsedHistoricalPilotDocument {
  const parsed = pilotDocumentSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      "Not a Phase KGR-1B brightdata-live-results document (missing generatedAt).",
    );
  }
  const generatedAtMs = Date.parse(parsed.data.generatedAt);
  if (!Number.isFinite(generatedAtMs)) {
    throw new Error(
      `Invalid pilot generatedAt timestamp: ${parsed.data.generatedAt}`,
    );
  }

  const validObservations: HistoricalImportRow[] = [];
  const exclusions: HistoricalPilotExclusion[] = [];

  for (const result of parsed.data.providerPilot?.results ?? []) {
    const outcome = validatePilotResult(
      result,
      "provider_pilot",
      parsed.data.generatedAt,
    );
    if ("row" in outcome) validObservations.push(outcome.row);
    else exclusions.push(outcome.exclusion);
  }
  for (const result of parsed.data.supplementalEndToEndPilot?.results ?? []) {
    const outcome = validatePilotResult(
      result,
      "supplemental_end_to_end_pilot",
      parsed.data.generatedAt,
    );
    if ("row" in outcome) validObservations.push(outcome.row);
    else exclusions.push(outcome.exclusion);
  }

  return {
    generatedAt: parsed.data.generatedAt,
    validObservations,
    exclusions,
  };
}

export type RouteHistoricalTargetsResult = {
  routed: RoutedHistoricalImportRow[];
  refused: Array<{
    row: HistoricalImportRow;
    reason: "UNSUPPORTED_MARKET" | "MARKET_TARGET_MISSING";
  }>;
};

/**
 * Market-split routing: Egypt (`locationCode === 2818`, `ar`) routes to the
 * `--project-eg` target and Saudi Arabia (`locationCode === 2682`, `ar`) to
 * the `--project-sa` target. Rows whose market has no configured target are
 * refused — an import never writes to any other project.
 */
export function routeHistoricalImportTargets(input: {
  rows: HistoricalImportRow[];
  projectEg?: string | null;
  projectSa?: string | null;
}): RouteHistoricalTargetsResult {
  const routed: RoutedHistoricalImportRow[] = [];
  const refused: RouteHistoricalTargetsResult["refused"] = [];

  for (const row of input.rows) {
    let projectId: string | null | undefined;
    if (row.locationCode === 2818) {
      projectId = input.projectEg;
      if (!projectId || !projectId.trim()) {
        refused.push({ row, reason: "MARKET_TARGET_MISSING" });
        continue;
      }
    } else if (row.locationCode === 2682) {
      projectId = input.projectSa;
      if (!projectId || !projectId.trim()) {
        refused.push({ row, reason: "MARKET_TARGET_MISSING" });
        continue;
      }
    } else {
      refused.push({ row, reason: "UNSUPPORTED_MARKET" });
      continue;
    }
    routed.push({ ...row, projectId });
  }

  return { routed, refused };
}

export type HistoricalKgrRecomputation = {
  keyword: string;
  outboundQuery: string;
  projectId: string;
  allintitleCount: number;
  monthlySearchVolume: number | null;
  volumeOrigin: "pilot_document" | "local_keyword_metrics" | null;
  status: KgrStatus;
  kgr: number | null;
  roundedKgr: string | null;
  classification: KgrClassification | null;
};

export type CompatibleLocalKeywordMetric = {
  projectId: string;
  keyword: string;
  locationCode: number;
  languageCode: string;
  searchVolume: number | null;
};

function normalizeKeywordKey(keyword: string): string {
  return keyword.normalize("NFC").trim().toLowerCase();
}

/**
 * Read-only KGR recomputation: joins each routed historical observation
 * against compatible existing `keyword_metrics` rows (same project_id,
 * location_code, language_code, normalized keyword) — WITHOUT writing any
 * synthetic `keyword_metrics` rows. A compatible local volume wins over the
 * pilot document's own volume evidence; keywords with neither stay
 * MISSING_VOLUME.
 */
export function recomputeHistoricalKgrValues(input: {
  rows: RoutedHistoricalImportRow[];
  localMetrics: CompatibleLocalKeywordMetric[];
}): HistoricalKgrRecomputation[] {
  const metricsByKey = new Map<
    string,
    {
      projectId: string;
      locationCode: number;
      languageCode: string;
      searchVolume: number | null;
    }
  >();
  for (const metric of input.localMetrics) {
    metricsByKey.set(
      `${metric.projectId}:${metric.locationCode}:${normalizeKeywordKey(metric.languageCode)}:${normalizeKeywordKey(metric.keyword)}`,
      {
        projectId: metric.projectId,
        locationCode: metric.locationCode,
        languageCode: metric.languageCode,
        searchVolume: metric.searchVolume,
      },
    );
  }

  return input.rows.map((row) => {
    const metric = metricsByKey.get(
      `${row.projectId}:${row.locationCode}:${normalizeKeywordKey(row.languageCode)}:${normalizeKeywordKey(row.keyword)}`,
    );
    const localVolume = metric?.searchVolume ?? null;
    const monthlySearchVolume =
      localVolume != null ? localVolume : row.pilotVolume;
    const volumeOrigin: HistoricalKgrRecomputation["volumeOrigin"] =
      monthlySearchVolume == null
        ? null
        : localVolume != null
          ? "local_keyword_metrics"
          : "pilot_document";

    const kgr = calculateKgr({
      allintitleCount: row.allintitleCount,
      monthlySearchVolume,
      expectedCountryCode: locationCodeToCountryCode(row.locationCode),
      expectedLocationCode: row.locationCode,
      expectedLanguageCode: row.languageCode,
      countProvenance: {
        provider: row.provider,
        outboundQuery: row.outboundQuery,
        countryCode: row.countryCode,
        locationCode: row.locationCode,
        languageCode: row.languageCode,
        searchEngine: "google",
        device: "desktop",
        observedAt: row.observedAt,
        confidence: "medium",
        querySemanticsVersion: row.querySemanticsVersion,
      },
      volumeProvenance: null,
      cacheStatus: "stored",
    });

    return {
      keyword: row.keyword,
      outboundQuery: row.outboundQuery,
      projectId: row.projectId,
      allintitleCount: row.allintitleCount,
      monthlySearchVolume,
      volumeOrigin,
      status: kgr.status,
      kgr: kgr.kgr,
      roundedKgr: kgr.roundedKgr,
      classification: kgr.classification,
    };
  });
}
