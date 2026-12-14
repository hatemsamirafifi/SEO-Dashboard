import type {
  OrganicSerpObservationInput,
  SerpEvidenceQualityReport,
} from "./evidence-quality";
import { normalizeUrlEvidenceKey, type SerpUrlKind } from "./url-normalizer";

export const EXPERIMENTAL_KD_MODEL_VERSION = "0.1.0-blocked" as const;

/**
 * One deterministic feature summary over a specific set of URL observations
 * (Phase 2C Part 2). Three summaries with different inclusion semantics are
 * produced per keyword, each tracking `observationCount` separately from
 * `uniqueUrlCount` so repeated SERP returns are never mistaken for
 * independent URL-level evidence:
 *
 * - `organicPositionWeighted`: every eligible top-10 organic row (with
 *   observed authority metrics) counted as its own observation; aggregates
 *   rank-weighted by `1 / log2(rank + 1)`.
 * - `deduplicatedReturnedUrls`: deduplicated by canonical URL — each unique
 *   valid returned URL counted exactly once using its first (highest-rank)
 *   returned occurrence; missing/invalid URLs excluded. This summary feeds
 *   the top-level feature vector so repeated URL returns NEVER double-count.
 * - `verifiedPageLevelAuthority`: strictly unique `specific_page_url` rows
 *   with verified URL-level authority; host-root URLs (domain-level or
 *   uncertain scope) and missing URLs are excluded.
 */
export type ExperimentalFeatureSummary = {
  /** Observations included in this summary (rows, or first occurrences for deduplicated summaries). */
  observationCount: number;
  /** Unique valid canonical URLs among the included observations. */
  uniqueUrlCount: number;
  urlCountWithLps: number;
  urlCountWithPaDa: number;
  urlCountWithRefDomains: number;
  medianLps: number | null;
  lowerQuartileLps: number | null;
  rankWeightedLps: number | null;
  medianPa: number | null;
  lowerQuartilePa: number | null;
  medianDa: number | null;
  medianLog1pRefDomains: number | null;
  medianLog1pExtBacklinks: number | null;
  medianTf: number | null;
  medianCf: number | null;
  outlierResistantTrimmedMeanLps: number | null;
};

export type ExperimentalKdFeatureVector = {
  modelVersion: typeof EXPERIMENTAL_KD_MODEL_VERSION;
  /**
   * Top-level counts/aggregates derive from `deduplicatedReturnedUrls` so
   * repeated authority observations of the same URL are never counted twice.
   */
  urlCountWithLps: number;
  urlCountWithPaDa: number;
  urlCountWithRefDomains: number;
  medianLps: number | null;
  lowerQuartileLps: number | null;
  rankWeightedLps: number | null;
  medianPa: number | null;
  lowerQuartilePa: number | null;
  medianDa: number | null;
  medianLog1pRefDomains: number | null;
  medianLog1pExtBacklinks: number | null;
  medianTf: number | null;
  medianCf: number | null;
  outlierResistantTrimmedMeanLps: number | null;
  /** Every eligible top-10 organic row counted separately (row-level aggregation). */
  organicPositionWeighted: ExperimentalFeatureSummary;
  /** Deduplicated by canonical URL — one observation per unique valid returned URL. */
  deduplicatedReturnedUrls: ExperimentalFeatureSummary;
  /** Unique specific-page URLs with verified URL-level authority only. */
  verifiedPageLevelAuthority: ExperimentalFeatureSummary;
  /** Intended semantics of the three summaries (kept visible to every consumer). */
  semanticsNotes: string[];
  collinearityWarnings: string[];
};

export type ExperimentalKdEvaluation = {
  modelVersion: typeof EXPERIMENTAL_KD_MODEL_VERSION;
  status: "calibration_blocked";
  activationAllowed: false;
  estimatedKd: null;
  abstainReason: string;
  evidenceCoverage: SerpEvidenceQualityReport["coverageCategory"];
  features: ExperimentalKdFeatureVector;
};

type FeatureObservation = {
  rank: number;
  canonicalUrl: string;
  urlKind: SerpUrlKind;
  lps: number | null;
  pa: number | null;
  da: number | null;
  refDomains: number | null;
  links: number | null;
  tf: number | null;
  cf: number | null;
};

const MIN_ORGANIC_TOP_ROWS = 10;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const a = sorted[mid - 1];
  const b = sorted[mid];
  return a !== undefined && b !== undefined ? (a + b) / 2 : null;
}

function lowerQuartile(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].toSorted((a, b) => a - b);
  const pos = (sorted.length - 1) * 0.25;
  const base = Math.floor(pos);
  const rest = pos - base;
  const low = sorted[base];
  const high = sorted[base + 1];
  if (low === undefined) return null;
  if (high === undefined) return low;
  return low + rest * (high - low);
}

function trimmedMean(values: number[]): number | null {
  if (values.length === 0) return null;
  if (values.length < 4) {
    return values.reduce((acc, v) => acc + v, 0) / values.length;
  }
  const sorted = [...values].toSorted((a, b) => a - b);
  const trimmed = sorted.slice(1, sorted.length - 1);
  return trimmed.reduce((acc, v) => acc + v, 0) / trimmed.length;
}

function computeRankWeightedMean(
  entries: Array<{ rank: number; value: number }>,
): number | null {
  if (entries.length === 0) return null;
  let weightedSum = 0;
  let weightTotal = 0;
  for (const entry of entries) {
    const safeRank = Math.max(1, entry.rank);
    const weight = 1 / Math.log2(safeRank + 1);
    weightedSum += entry.value * weight;
    weightTotal += weight;
  }
  return weightTotal > 0 ? weightedSum / weightTotal : null;
}

function countUrlsWithMetric(
  observations: FeatureObservation[],
  pick: (obs: FeatureObservation) => boolean,
): number {
  return new Set(observations.filter(pick).map((obs) => obs.canonicalUrl)).size;
}

function summarizeFeatureObservations(
  observations: FeatureObservation[],
): ExperimentalFeatureSummary {
  const uniqueUrlCount = new Set(observations.map((o) => o.canonicalUrl)).size;
  const lpsValues: number[] = [];
  const lpsPairs: Array<{ rank: number; value: number }> = [];
  const paVals: number[] = [];
  const daVals: number[] = [];
  const refDomainLogs: number[] = [];
  const extBacklinkLogs: number[] = [];
  const tfVals: number[] = [];
  const cfVals: number[] = [];

  for (const obs of observations) {
    if (obs.lps !== null) {
      lpsValues.push(obs.lps);
      lpsPairs.push({ rank: obs.rank, value: obs.lps });
    }
    if (obs.pa !== null) paVals.push(obs.pa);
    if (obs.da !== null) daVals.push(obs.da);
    if (obs.refDomains !== null && obs.refDomains >= 0) {
      refDomainLogs.push(Math.log1p(obs.refDomains));
    }
    if (obs.links !== null && obs.links >= 0) {
      extBacklinkLogs.push(Math.log1p(obs.links));
    }
    if (obs.tf !== null) tfVals.push(obs.tf);
    if (obs.cf !== null) cfVals.push(obs.cf);
  }

  return {
    observationCount: observations.length,
    uniqueUrlCount,
    urlCountWithLps: countUrlsWithMetric(observations, (o) => o.lps !== null),
    urlCountWithPaDa: countUrlsWithMetric(
      observations,
      (o) => o.pa !== null && o.da !== null,
    ),
    urlCountWithRefDomains: countUrlsWithMetric(
      observations,
      (o) => o.refDomains !== null && o.refDomains >= 0,
    ),
    medianLps: median(lpsValues),
    lowerQuartileLps: lowerQuartile(lpsValues),
    rankWeightedLps: computeRankWeightedMean(lpsPairs),
    medianPa: median(paVals),
    lowerQuartilePa: lowerQuartile(paVals),
    medianDa: median(daVals),
    medianLog1pRefDomains: median(refDomainLogs),
    medianLog1pExtBacklinks: median(extBacklinkLogs),
    medianTf: median(tfVals),
    medianCf: median(cfVals),
    outlierResistantTrimmedMeanLps: trimmedMean(lpsValues),
  };
}

function hasAuthoritySignal(obs: FeatureObservation): boolean {
  return (
    obs.lps !== null ||
    obs.pa !== null ||
    obs.da !== null ||
    (obs.refDomains !== null && obs.refDomains >= 0)
  );
}

/** Narrow an unknown metric to a finite number or null (never coerced). */
function finiteMetricOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Deduplicate observations by canonical URL, keeping the first (highest-rank)
 * returned occurrence of each URL as its single representative. Metric values
 * come from that representative occurrence only — conservative by design.
 */
function deduplicateByUrl(
  observations: FeatureObservation[],
): FeatureObservation[] {
  const byCanonical = new Map<string, FeatureObservation>();
  for (const obs of observations) {
    const existing = byCanonical.get(obs.canonicalUrl);
    if (!existing || obs.rank < existing.rank) {
      byCanonical.set(obs.canonicalUrl, obs);
    }
  }
  return [...byCanonical.values()];
}

/**
 * Pure feature extractor for future offline KD research (Section 14).
 * Never derives Search Volume / CPC / paid competition features and explicitly
 * flags collinearity when composite LPS co-occurs with Moz PA/DA or Majestic TF/CF.
 *
 * Phase 2C Part 2 semantics: three separate summaries are produced
 * (`organicPositionWeighted`, `deduplicatedReturnedUrls`,
 * `verifiedPageLevelAuthority`); the top-level fields of the returned vector
 * are populated from `deduplicatedReturnedUrls`, so top-level summary metrics
 * count each unique valid URL exactly once and never double-count repeated
 * authority observations. The model itself stays unconditionally blocked —
 * this function extracts features only; it never trains or scores.
 */
export function extractExperimentalKdFeatures(
  items: OrganicSerpObservationInput[],
): ExperimentalKdFeatureVector {
  const organic = items
    .filter((i) => !i.resultType || i.resultType.toUpperCase() === "ORGANIC")
    .slice(0, MIN_ORGANIC_TOP_ROWS);

  const observations: FeatureObservation[] = [];
  for (const row of organic) {
    const norm = normalizeUrlEvidenceKey(row.url);
    // Missing/invalid URLs cannot carry URL-level authority; they are
    // excluded from every authority aggregate below (empty canonical key).
    observations.push({
      rank: row.rank,
      canonicalUrl: norm.valid && norm.canonicalUrl ? norm.canonicalUrl : "",
      urlKind: norm.urlKind,
      lps: finiteMetricOrNull(row.lps),
      pa: finiteMetricOrNull(row.pa),
      da: finiteMetricOrNull(row.da),
      refDomains: finiteMetricOrNull(row.refDomains),
      links: finiteMetricOrNull(row.links),
      tf: finiteMetricOrNull(row.tf),
      cf: finiteMetricOrNull(row.cf),
    });
  }

  // 1. Row-level aggregation: every top-10 organic row with at least one
  //    observed authority metric is its own observation.
  const organicPositionWeighted = summarizeFeatureObservations(
    observations.filter(hasAuthoritySignal),
  );

  // 2. Deduplicated by canonical URL: unique valid URLs only (missing and
  //    invalid URLs excluded); each URL represented by its first/highest
  //    returned occurrence.
  const dedupReps = deduplicateByUrl(
    observations.filter((obs) => obs.canonicalUrl !== ""),
  );
  const deduplicatedReturnedUrls = summarizeFeatureObservations(dedupReps);

  // 3. Verified URL-level authority: unique specific_page_url representatives
  //    only (host-root URLs carry domain_or_uncertain_scope and are excluded,
  //    as are missing/invalid URLs).
  const verifiedRepresentatives = dedupReps.filter(
    (obs) => obs.urlKind === "specific_page_url" && hasAuthoritySignal(obs),
  );
  const verifiedPageLevelAuthority = summarizeFeatureObservations(
    verifiedRepresentatives,
  );

  // Collinearity flags stay observation-level as before (row presence).
  const hasAnyLps = organic.some(
    (row) => typeof row.lps === "number" && Number.isFinite(row.lps),
  );
  const hasAnyPa = organic.some(
    (row) => typeof row.pa === "number" && Number.isFinite(row.pa),
  );
  const hasAnyTf = organic.some(
    (row) => typeof row.tf === "number" && Number.isFinite(row.tf),
  );
  const collinearityWarnings: string[] = [];
  if (hasAnyLps && (hasAnyPa || hasAnyTf)) {
    collinearityWarnings.push(
      "Composite LPS already incorporates Moz DA/PA and Majestic CF/TF; do not sum unweighted raw LPS alongside constituent Moz/Majestic metrics without orthogonalization.",
    );
  }
  if (
    deduplicatedReturnedUrls.urlCountWithRefDomains > 0 &&
    deduplicatedReturnedUrls.medianLog1pExtBacklinks !== null
  ) {
    collinearityWarnings.push(
      "log1p(ExtBackLinks) is strongly correlated with log1p(RefDomains) and prone to sitewide link inflation.",
    );
  }

  const semanticsNotes = [
    "organicPositionWeighted counts every eligible top-10 organic row (with observed authority metrics) as a separate observation: observationCount can exceed uniqueUrlCount when a domain returns several ranking URLs, and rank weighting uses 1/log2(rank+1) over the rows' original organic ranks.",
    "deduplicatedReturnedUrls counts each unique valid returned URL exactly once using its first (highest-rank) returned occurrence; missing or invalid URLs are excluded, and aggregate metric values come from that first occurrence only.",
    "verifiedPageLevelAuthority counts strictly unique specific_page_url rows with verified URL-level authority; host-root URLs (domain-level or uncertain scope) and missing/invalid URLs are never counted here.",
    "Top-level counts and aggregates derive from deduplicatedReturnedUrls, so repeated authority observations of the same returned URL never double-count as independent evidence.",
  ];

  return {
    modelVersion: EXPERIMENTAL_KD_MODEL_VERSION,
    urlCountWithLps: deduplicatedReturnedUrls.urlCountWithLps,
    urlCountWithPaDa: deduplicatedReturnedUrls.urlCountWithPaDa,
    urlCountWithRefDomains: deduplicatedReturnedUrls.urlCountWithRefDomains,
    medianLps: deduplicatedReturnedUrls.medianLps,
    lowerQuartileLps: deduplicatedReturnedUrls.lowerQuartileLps,
    rankWeightedLps: deduplicatedReturnedUrls.rankWeightedLps,
    medianPa: deduplicatedReturnedUrls.medianPa,
    lowerQuartilePa: deduplicatedReturnedUrls.lowerQuartilePa,
    medianDa: deduplicatedReturnedUrls.medianDa,
    medianLog1pRefDomains: deduplicatedReturnedUrls.medianLog1pRefDomains,
    medianLog1pExtBacklinks: deduplicatedReturnedUrls.medianLog1pExtBacklinks,
    medianTf: deduplicatedReturnedUrls.medianTf,
    medianCf: deduplicatedReturnedUrls.medianCf,
    outlierResistantTrimmedMeanLps:
      deduplicatedReturnedUrls.outlierResistantTrimmedMeanLps,
    organicPositionWeighted,
    deduplicatedReturnedUrls,
    verifiedPageLevelAuthority,
    semanticsNotes,
    collinearityWarnings,
  };
}

/**
 * Pure versioned interface for future model inference (Section 14).
 * Unconditionally abstains in Phase 2A until a sufficient stratified dataset passes validation.
 */
export function evaluateExperimentalKdModel(input: {
  items: OrganicSerpObservationInput[];
  quality: SerpEvidenceQualityReport;
}): ExperimentalKdEvaluation {
  const features = extractExperimentalKdFeatures(input.items);

  return {
    modelVersion: EXPERIMENTAL_KD_MODEL_VERSION,
    status: "calibration_blocked",
    activationAllowed: false,
    estimatedKd: null,
    abstainReason:
      "Calibration blocked: insufficient labeled Mangools SERP pairs and incomplete RefDomains coverage in available snapshots; feature extraction is observation-only.",
    evidenceCoverage: input.quality.coverageCategory,
    features,
  };
}
