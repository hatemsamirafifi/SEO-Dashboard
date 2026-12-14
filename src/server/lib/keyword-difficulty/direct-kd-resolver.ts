import type { MangoolsKdCalculationResult } from "@/server/lib/mangools/types";
import {
  getKdSourceLabel,
  normalizeKdProviderId,
} from "@/shared/kd-provenance";
import {
  analyzeCachedSerpCompetition,
  normalizeMangoolsSerpForCompetition,
  type NormalizedCompetitionSerpInput,
  type SerpCompetitionAssessment,
} from "./competition-engine";
import type { EvidenceCoverageCategory } from "./evidence-quality";

export type KdResolutionMode =
  | "direct_provider"
  | "serp_competition_only"
  | "unavailable"
  | "estimated_model"; // Reserved for validated future models; never emitted as active numeric result in Phase 2A.

export type ResolvedDirectKdContract = {
  keywordDifficulty: number | null;
  kdSource: string | null;
  kdSourceLabel: string;
  /** Phase 2A never emits active `estimated_model` numbers. */
  kdMode: Exclude<KdResolutionMode, "estimated_model">;
  providerMeasuredAt: string | null;
  fetchedAt: string | null;
  freshness: "fresh" | "stale" | "unknown";
  market: number;
  language: string;
  device: "desktop" | "mobile";
  evidenceCoverage: EvidenceCoverageCategory;
  evidenceReference: string | null;
  missingEvidenceReasons: string[];
  competitionAssessment: SerpCompetitionAssessment | null;
};

function resolveFromMangoolsResult(input: {
  mangoolsResult: MangoolsKdCalculationResult;
  locationCode: number;
  languageCode: string;
  device: "desktop" | "mobile";
  requireFreshDirect?: boolean;
  now?: Date;
}): ResolvedDirectKdContract {
  const { mangoolsResult } = input;
  const scopeMatch =
    mangoolsResult.locationCode === input.locationCode &&
    mangoolsResult.languageCode.trim().toLowerCase() ===
      input.languageCode.trim().toLowerCase() &&
    mangoolsResult.platform === input.device;

  const competitionAssessment = analyzeCachedSerpCompetition(
    normalizeMangoolsSerpForCompetition(mangoolsResult),
    {
      expectedScope: {
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        device: input.device,
      },
      now: input.now,
    },
  );

  const freshness: "fresh" | "stale" | "unknown" =
    mangoolsResult.stale === true
      ? "stale"
      : competitionAssessment.freshness.status;

  const validNumericKd =
    typeof mangoolsResult.keywordDifficulty === "number" &&
    Number.isFinite(mangoolsResult.keywordDifficulty) &&
    mangoolsResult.keywordDifficulty >= 0 &&
    mangoolsResult.keywordDifficulty <= 100;

  if (
    scopeMatch &&
    validNumericKd &&
    (!input.requireFreshDirect || freshness === "fresh")
  ) {
    return {
      keywordDifficulty: mangoolsResult.keywordDifficulty,
      kdSource: "mangools",
      kdSourceLabel: getKdSourceLabel("mangools"),
      kdMode: "direct_provider",
      providerMeasuredAt: mangoolsResult.updatedAt ?? null,
      fetchedAt: mangoolsResult.updatedAt ?? null,
      freshness,
      market: input.locationCode,
      language: input.languageCode,
      device: input.device,
      evidenceCoverage: competitionAssessment.evidenceQuality.coverageCategory,
      evidenceReference: mangoolsResult.evidenceReference ?? null,
      missingEvidenceReasons:
        competitionAssessment.evidenceQuality.missingMetricReasons,
      competitionAssessment,
    };
  }

  return {
    keywordDifficulty: null,
    kdSource: null,
    kdSourceLabel: getKdSourceLabel(null),
    kdMode: "serp_competition_only",
    providerMeasuredAt: mangoolsResult.updatedAt ?? null,
    fetchedAt: mangoolsResult.updatedAt ?? null,
    freshness,
    market: input.locationCode,
    language: input.languageCode,
    device: input.device,
    evidenceCoverage: competitionAssessment.evidenceQuality.coverageCategory,
    evidenceReference: mangoolsResult.evidenceReference ?? null,
    missingEvidenceReasons: [
      ...(!scopeMatch ? ["Cached Mangools SERP scope mismatch"] : []),
      ...(validNumericKd && input.requireFreshDirect && freshness !== "fresh"
        ? [
            "Cached provider KD is stale and fresh direct observation was required",
          ]
        : []),
      ...(!validNumericKd ? ["Provider did not return a valid KD score"] : []),
      ...competitionAssessment.evidenceQuality.missingMetricReasons,
    ],
    competitionAssessment,
  };
}

/**
 * Resolve KD mode cleanly without overwriting direct provider observations
 * or substituting stale/estimated numbers when fresh direct KD is requested.
 */
export function resolveDirectProviderKd(input: {
  keyword: string;
  locationCode: number;
  languageCode: string;
  device: "desktop" | "mobile";
  mangoolsResult?: MangoolsKdCalculationResult | null;
  historicalProviderKd?: {
    difficulty: number | null;
    provider: string | null;
    measuredAt: string | null;
    fetchedAt: string | null;
    isStale?: boolean;
  } | null;
  cachedSerp?: NormalizedCompetitionSerpInput | null;
  requireFreshDirect?: boolean;
  now?: Date;
}): ResolvedDirectKdContract {
  const { mangoolsResult, cachedSerp, historicalProviderKd } = input;

  if (mangoolsResult) {
    return resolveFromMangoolsResult({
      mangoolsResult,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      device: input.device,
      requireFreshDirect: input.requireFreshDirect,
      now: input.now,
    });
  }

  // 2. Other direct/historical provider KD (never mislabeled as Mangools or SE Ranking)
  if (
    historicalProviderKd &&
    typeof historicalProviderKd.difficulty === "number" &&
    Number.isFinite(historicalProviderKd.difficulty) &&
    historicalProviderKd.difficulty >= 0 &&
    historicalProviderKd.difficulty <= 100
  ) {
    const providerId = normalizeKdProviderId(historicalProviderKd.provider);
    const measuredMs = historicalProviderKd.measuredAt
      ? Date.parse(historicalProviderKd.measuredAt)
      : Number.NaN;
    const nowMs = (input.now ?? new Date()).getTime();
    const freshness: "fresh" | "stale" | "unknown" =
      historicalProviderKd.isStale === true
        ? "stale"
        : historicalProviderKd.isStale === false
          ? "fresh"
          : Number.isFinite(measuredMs)
            ? nowMs - measuredMs <= 30 * 86_400_000
              ? "fresh"
              : "stale"
            : "unknown";
    if (!input.requireFreshDirect || freshness === "fresh") {
      const comp = cachedSerp
        ? analyzeCachedSerpCompetition(cachedSerp, {
            expectedScope: {
              locationCode: input.locationCode,
              languageCode: input.languageCode,
              device: input.device,
            },
            now: input.now,
          })
        : null;
      return {
        keywordDifficulty: historicalProviderKd.difficulty,
        kdSource: providerId,
        kdSourceLabel: getKdSourceLabel(providerId),
        kdMode: "direct_provider",
        providerMeasuredAt: historicalProviderKd.measuredAt,
        fetchedAt: historicalProviderKd.fetchedAt,
        freshness,
        market: input.locationCode,
        language: input.languageCode,
        device: input.device,
        evidenceCoverage:
          comp?.evidenceQuality.coverageCategory ?? "insufficient",
        evidenceReference: null,
        missingEvidenceReasons: comp?.evidenceQuality.missingMetricReasons ?? [
          "No paired SERP evidence attached to historical KD row",
        ],
        competitionAssessment: comp,
      };
    }
  }

  // 3. Cached metricless SERP (Serper / Historical DataForSEO SERP) -> Competition Only
  if (cachedSerp) {
    const comp = analyzeCachedSerpCompetition(cachedSerp, {
      expectedScope: {
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        device: input.device,
      },
      now: input.now,
    });
    return {
      keywordDifficulty: null,
      kdSource: null,
      kdSourceLabel: getKdSourceLabel(null),
      kdMode: "serp_competition_only",
      providerMeasuredAt: comp.freshness.providerMeasuredAt,
      fetchedAt: comp.freshness.fetchedAt,
      freshness: comp.freshness.status,
      market: input.locationCode,
      language: input.languageCode,
      device: input.device,
      evidenceCoverage: comp.evidenceQuality.coverageCategory,
      evidenceReference: null,
      missingEvidenceReasons: comp.missingLinkEvidence,
      competitionAssessment: comp,
    };
  }

  // 4. Nothing usable cached
  return {
    keywordDifficulty: null,
    kdSource: null,
    kdSourceLabel: getKdSourceLabel(null),
    kdMode: "unavailable",
    providerMeasuredAt: null,
    fetchedAt: null,
    freshness: "unknown",
    market: input.locationCode,
    language: input.languageCode,
    device: input.device,
    evidenceCoverage: "insufficient",
    evidenceReference: null,
    missingEvidenceReasons: [
      "No cached provider KD or compatible SERP snapshot available",
    ],
    competitionAssessment: null,
  };
}
