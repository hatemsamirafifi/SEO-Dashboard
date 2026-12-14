import type {
  MangoolsCompetitorMetric,
  MangoolsKdCalculationResult,
  MangoolsSerpEvidenceEnvelopeV1,
} from "@/server/lib/mangools/types";
import {
  assessSerpEvidenceQuality,
  type EvidenceCoverageCategory,
  type SerpEvidenceQualityReport,
} from "./evidence-quality";
import {
  extractExperimentalKdFeatures,
  type ExperimentalKdFeatureVector,
} from "./experimental-model";
import { normalizeUrlEvidenceKey } from "./url-normalizer";

export type CalibrationCandidateInput = {
  source:
    | "mangools_direct_serp"
    | "mangools_compkw_or_gap"
    | "dataforseo_historical"
    | (string & {});
  keyword: string;
  locationCode: number;
  languageCode: string;
  device: "desktop" | "mobile";
  providerKd: number | null;
  providerMeasuredAt: string | null;
  serpResult?: MangoolsKdCalculationResult | null;
  evidenceEnvelope?: MangoolsSerpEvidenceEnvelopeV1 | null;
};

export type EligibleCalibrationSample = {
  sampleKey: string;
  keyword: string;
  normalizedKeyword: string;
  locationCode: number;
  languageCode: string;
  device: "desktop" | "mobile";
  targetKd: number;
  providerMeasuredAt: string | null;
  organicCount: number;
  uniqueDomains: string[];
  uniqueUrls: string[];
  refDomainsCovered: number;
  features: ExperimentalKdFeatureVector;
};

export type ExcludedCalibrationSample = {
  keyword: string;
  source: string;
  reason: string;
};

/**
 * Triage summary for a direct Mangools SERP candidate with a valid KD and
 * paired SERP items that does NOT meet the full calibration-grade bar. These
 * candidates are recorded for future calibration work but are never eligible
 * training samples today.
 */
export type CalibrationCandidateSummary = {
  sampleKey: string;
  keyword: string;
  normalizedKeyword: string;
  locationCode: number;
  languageCode: string;
  device: "desktop" | "mobile";
  targetKd: number;
  providerMeasuredAt: string | null;
  organicCount: number;
  uniqueUrlCount: number;
  invalidOrMissingUrlCount: number;
  rootUrlCount: number;
  specificPageUrlCount: number;
  verifiedUrlLevelAuthorityCount: number;
  domainOrUncertainScopeAuthorityCount: number;
  urlAuthorityCoverageCount: number;
  lpsCoverageCount: number;
  refDomainsCoverageCount: number;
  coverageCategory: EvidenceCoverageCategory;
  features: ExperimentalKdFeatureVector;
  exclusionReason: string;
};

export type CalibrationDatasetReport = {
  eligibleCount: number;
  excludedCount: number;
  eligibleSamples: EligibleCalibrationSample[];
  excludedSamples: ExcludedCalibrationSample[];
  historicalDataForSeoSeparatedCount: number;
  holdoutLeakageWarnings: string[];
  calibrationReady: boolean;
  minimumRequiredSamples: number;
  /**
   * Samples meeting the legacy minimum evidence gate but carrying incomplete
   * RefDomains (refDomainsCoverageCount < 6): NOT complete reference data for
   * a model requiring RefDomains, so never calibration-grade today.
   */
  legacyAuthorityWithoutRefDomains: EligibleCalibrationSample[];
  /**
   * Cross-cutting list of direct Mangools SERP candidates carrying
   * RefDomains observations (refDomainsCoverageCount > 0). Overlaps the
   * partial/calibration-grade buckets by design — it is an observations-present
   * index of newly usable authority data, not an eligibility verdict.
   */
  newAuthorityWithRefDomains: CalibrationCandidateSummary[];
  /**
   * Direct Mangools SERP candidates with valid KD and items that fail the full
   * calibration-grade bar in any other respect (e.g. Stage A snapshots with 5
   * unique URLs, a missing URL, or missing LPS/RefDomains on a legacy-gate
   * passer) and are therefore not classifiable in the RefDomains bucket.
   */
  partialEvidence: CalibrationCandidateSummary[];
  /** Samples meeting the FULL calibration-grade bar (subset of eligibleSamples). */
  calibrationGradeEvidence: EligibleCalibrationSample[];
  /** Always "calibration_blocked" in Phase 2C: no model trains or scores. */
  calibrationStatus: "calibration_blocked";
  activationAllowed: false;
  estimatedKd: null;
  thresholdNotice: string;
};

const MIN_CALIBRATION_SAMPLES = 25;
const MIN_REFDOMAINS_COVERAGE = 6;
const MIN_LPS_COVERAGE = 6;
/**
 * Preliminary feasibility threshold copy — 25 samples are NOT proof of
 * statistical validity; they only indicate a calibration run might start.
 */
const THRESHOLD_NOTICE =
  "The minimum 25-sample threshold is a preliminary feasibility threshold only, not proof of statistical validity.";

function buildCandidateSummary(input: {
  sampleKey: string;
  keyword: string;
  normalizedKeyword: string;
  locationCode: number;
  languageCode: string;
  device: "desktop" | "mobile";
  targetKd: number;
  providerMeasuredAt: string | null;
  quality: SerpEvidenceQualityReport;
  items: MangoolsCompetitorMetric[];
}): CalibrationCandidateSummary {
  const { quality } = input;
  return {
    sampleKey: input.sampleKey,
    keyword: input.keyword,
    normalizedKeyword: input.normalizedKeyword,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    device: input.device,
    targetKd: input.targetKd,
    providerMeasuredAt: input.providerMeasuredAt,
    organicCount: quality.organicResultCount,
    uniqueUrlCount: quality.uniqueOrganicUrlCount,
    invalidOrMissingUrlCount: quality.invalidOrMissingUrlCount,
    rootUrlCount: quality.rootUrlCount ?? 0,
    specificPageUrlCount: quality.specificPageUrlCount ?? 0,
    verifiedUrlLevelAuthorityCount: quality.verifiedUrlLevelAuthorityCount ?? 0,
    domainOrUncertainScopeAuthorityCount:
      quality.domainOrUncertainScopeAuthorityCount ?? 0,
    urlAuthorityCoverageCount: quality.urlAuthorityCoverageCount,
    lpsCoverageCount: quality.lpsCoverageCount,
    refDomainsCoverageCount: quality.refDomainsCoverageCount,
    coverageCategory: quality.coverageCategory,
    features: extractExperimentalKdFeatures(input.items),
    exclusionReason: "incomplete_calibration_grade_evidence",
  };
}

/** Structural subset of `MangoolsCompetitorMetric` usable as observation rows. */
function meetsFullCalibrationGradeBar(
  quality: SerpEvidenceQualityReport,
): boolean {
  return (
    quality.organicResultCount >= 8 &&
    quality.invalidOrMissingUrlCount === 0 &&
    quality.urlAuthorityCoverageCount >= 6 &&
    quality.lpsCoverageCount >= MIN_LPS_COVERAGE &&
    quality.refDomainsCoverageCount >= MIN_REFDOMAINS_COVERAGE &&
    quality.scopeCompatible
  );
}

/**
 * Offline calibration dataset builder (Section 15).
 * Pairs verified direct Mangools KD with compatible SERP + URL evidence,
 * keeps historical DataForSEO & SERP-less compkw/gap KD out of training labels,
 * deduplicates repeated observations, and flags keyword/domain leakage clusters.
 */
export function buildOfflineCalibrationDataset(
  candidates: CalibrationCandidateInput[],
): CalibrationDatasetReport {
  const seenSampleKeys = new Set<string>();
  const eligibleSamples: EligibleCalibrationSample[] = [];
  const excludedSamples: ExcludedCalibrationSample[] = [];
  const legacyAuthorityWithoutRefDomains: EligibleCalibrationSample[] = [];
  const newAuthorityWithRefDomains: CalibrationCandidateSummary[] = [];
  const partialEvidence: CalibrationCandidateSummary[] = [];
  const calibrationGradeEvidence: EligibleCalibrationSample[] = [];
  let historicalDataForSeoSeparatedCount = 0;

  for (const candidate of candidates) {
    if (candidate.source === "dataforseo_historical") {
      historicalDataForSeoSeparatedCount += 1;
      excludedSamples.push({
        keyword: candidate.keyword,
        source: candidate.source,
        reason: "historical_dataforseo_kept_separate_not_mangools_label",
      });
      continue;
    }

    if (candidate.source !== "mangools_direct_serp") {
      excludedSamples.push({
        keyword: candidate.keyword,
        source: candidate.source,
        reason: "missing_paired_serp_evidence",
      });
      continue;
    }

    const kd = candidate.providerKd;
    if (typeof kd !== "number" || !Number.isFinite(kd) || kd < 0 || kd > 100) {
      excludedSamples.push({
        keyword: candidate.keyword,
        source: candidate.source,
        reason: "invalid_or_missing_provider_kd",
      });
      continue;
    }

    const serp = candidate.serpResult;
    const envItems = candidate.evidenceEnvelope?.normalizedUrlEvidence;
    const items: MangoolsCompetitorMetric[] | null =
      envItems ?? serp?.competitorMetrics ?? null;
    if (!items || items.length === 0) {
      excludedSamples.push({
        keyword: candidate.keyword,
        source: candidate.source,
        reason: "missing_serp_competitor_evidence",
      });
      continue;
    }

    if (
      serp &&
      (serp.locationCode !== candidate.locationCode ||
        serp.languageCode.trim().toLowerCase() !==
          candidate.languageCode.trim().toLowerCase() ||
        serp.platform !== candidate.device)
    ) {
      excludedSamples.push({
        keyword: candidate.keyword,
        source: candidate.source,
        reason: "scope_mismatch",
      });
      continue;
    }

    const normalizedKeyword = candidate.keyword
      .trim()
      .normalize("NFC")
      .toLowerCase();
    const languageCode = candidate.languageCode.trim().toLowerCase();
    const sampleKey = `${normalizedKeyword}:${candidate.locationCode}:${languageCode}:${candidate.device}`;
    if (seenSampleKeys.has(sampleKey)) {
      excludedSamples.push({
        keyword: candidate.keyword,
        source: candidate.source,
        reason: "duplicate_observation",
      });
      continue;
    }

    const quality = assessSerpEvidenceQuality({
      items,
      providerMeasuredAt: candidate.providerMeasuredAt,
      isStale: false,
      scopeCompatible: true,
    });

    const baseSummaryInput = {
      sampleKey,
      keyword: candidate.keyword,
      normalizedKeyword,
      locationCode: candidate.locationCode,
      languageCode,
      device: candidate.device,
      targetKd: kd,
      providerMeasuredAt: candidate.providerMeasuredAt,
      quality,
      items,
    };

    // Preserve the existing minimum evidence gate; Stage A snapshots with
    // fewer than 6 unique authority-covered URLs stay uneligible.
    if (
      quality.organicResultCount < 8 ||
      quality.urlAuthorityCoverageCount < 6
    ) {
      excludedSamples.push({
        keyword: candidate.keyword,
        source: candidate.source,
        reason: "insufficient_url_authority_coverage",
      });
      const summary = {
        ...buildCandidateSummary(baseSummaryInput),
        exclusionReason: "insufficient_url_authority_coverage",
      };
      partialEvidence.push(summary);
      if (quality.refDomainsCoverageCount > 0) {
        newAuthorityWithRefDomains.push({ ...summary });
      }
      continue;
    }

    seenSampleKeys.add(sampleKey);

    const uniqueDomains = new Set<string>();
    const uniqueUrls = new Set<string>();
    for (const item of items) {
      const norm = normalizeUrlEvidenceKey(item.url);
      if (norm.canonicalUrl) uniqueUrls.add(norm.canonicalUrl);
      const dom = norm.rootDomain || item.domain?.trim().toLowerCase();
      if (dom) uniqueDomains.add(dom);
    }

    const sample: EligibleCalibrationSample = {
      sampleKey,
      keyword: candidate.keyword,
      normalizedKeyword,
      locationCode: candidate.locationCode,
      languageCode,
      device: candidate.device,
      targetKd: kd,
      providerMeasuredAt: candidate.providerMeasuredAt,
      organicCount: quality.organicResultCount,
      uniqueDomains: [...uniqueDomains],
      uniqueUrls: [...uniqueUrls],
      refDomainsCovered: quality.refDomainsCoverageCount,
      features: extractExperimentalKdFeatures(items),
    };

    eligibleSamples.push(sample);

    if (meetsFullCalibrationGradeBar(quality)) {
      calibrationGradeEvidence.push(sample);
      if (quality.refDomainsCoverageCount > 0) {
        newAuthorityWithRefDomains.push(
          buildCandidateSummary({ ...baseSummaryInput, quality }),
        );
      }
    } else if (quality.refDomainsCoverageCount < MIN_REFDOMAINS_COVERAGE) {
      // Legacy-gate passer whose ONLY full-bar gap is incomplete RefDomains:
      // real authority data, but incomplete reference data for a model
      // requiring RefDomains — preserved as eligible, never calibration-grade.
      legacyAuthorityWithoutRefDomains.push(sample);
    } else {
      const summary = {
        ...buildCandidateSummary({ ...baseSummaryInput, quality }),
        exclusionReason: "missing_lps_or_invalid_urls_in_calibration_grade",
      };
      partialEvidence.push(summary);
    }
  }

  const holdoutLeakageWarnings = detectHoldoutLeakageRisks(eligibleSamples);

  return {
    eligibleCount: eligibleSamples.length,
    excludedCount: excludedSamples.length,
    eligibleSamples,
    excludedSamples,
    historicalDataForSeoSeparatedCount,
    holdoutLeakageWarnings,
    // Calibration readiness keys off FULL grading evidence only — legacy
    // RefDomains-incomplete samples never make calibration "ready".
    calibrationReady:
      calibrationGradeEvidence.length >= MIN_CALIBRATION_SAMPLES,
    minimumRequiredSamples: MIN_CALIBRATION_SAMPLES,
    legacyAuthorityWithoutRefDomains,
    newAuthorityWithRefDomains,
    partialEvidence,
    calibrationGradeEvidence,
    calibrationStatus: "calibration_blocked",
    activationAllowed: false,
    estimatedKd: null,
    thresholdNotice: THRESHOLD_NOTICE,
  };
}

function detectHoldoutLeakageRisks(
  samples: EligibleCalibrationSample[],
): string[] {
  const warnings: string[] = [];
  if (samples.length < 2) return warnings;

  const domainToKeywords = new Map<string, string[]>();
  for (const s of samples) {
    for (const d of s.uniqueDomains) {
      const list = domainToKeywords.get(d) ?? [];
      list.push(s.normalizedKeyword);
      domainToKeywords.set(d, list);
    }
  }

  const sharedDomains = [...domainToKeywords.entries()]
    .filter(([, kws]) => kws.length > 1)
    .map(([d]) => d);
  if (sharedDomains.length > 0) {
    warnings.push(
      `${sharedDomains.length} domain(s) appear across multiple eligible SERPs (${sharedDomains.slice(0, 5).join(", ")}); future train/holdout splits must group by domain/keyword cluster.`,
    );
  }

  return warnings;
}
