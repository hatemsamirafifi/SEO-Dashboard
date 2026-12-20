/**
 * Blinded 3-reviewer workbook packaging for Market-Level KD.
 * Packages anonymized, leakage-free reviewer workbooks with blank ratings.
 */
import { z } from "zod";
import {
  createMulberry32Seeder,
  isRecord,
  isValidIsoTimestamp,
  sha256Canonical,
  shuffleDeterministic,
  type MarketDatasetPartition,
} from "./market-level-dataset-tooling";

export const MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1 = {
  studyId: "market-level-kd-validation-v1",
  protocolVersion: "market-level-human-review-v1",
  reviewerCount: 3,
  adjudicatorCount: 1,
  ordinalScaleDefinitions: [
    {
      rating: 1,
      label: "Very Low",
      definition:
        "General market-level organic competition is very low (NOT a website-specific ranking probability): top results are weak/irrelevant and easily displaced.",
    },
    {
      rating: 2,
      label: "Low",
      definition:
        "General market-level organic competition is low (NOT a website-specific ranking probability): modest page-level evidence is present but gaps remain.",
    },
    {
      rating: 3,
      label: "Moderate",
      definition:
        "General market-level organic competition is moderate (NOT a website-specific ranking probability): solid pages with mixed content and authority signals.",
    },
    {
      rating: 4,
      label: "High",
      definition:
        "General market-level organic competition is high (NOT a website-specific ranking probability): strong, focused pages and consistently competitive domains.",
    },
    {
      rating: 5,
      label: "Very High",
      definition:
        "General market-level organic competition is very high (NOT a website-specific ranking probability): dominant, highly optimized top results across the SERP.",
    },
  ],
  primaryAgreementStatistic: "krippendorff_alpha_ordinal_3_rater",
  secondaryAgreementMetrics: [
    "mean_pairwise_quadratic_weighted_kappa",
    "exact_agreement_rate",
    "within_1_band_agreement_rate",
    "abstention_rate",
  ],
  thresholds: {
    minKrippendorffAlphaOrdinal: 0.65,
    minMeanWeightedKappa: 0.7,
    maxAbstentionRate01: 0.2,
  },
  adjudicationTriggers: {
    minOrdinalSpread: 2,
    anyAbstentionDisagreement: true,
  },
} as const;

export type MarketSerpSnapshotRow = {
  rank: number;
  url: string;
  domain: string;
  title: string;
  wordCount: number;
  h1Matched: boolean;
};

export type MarketReviewCaseInput = {
  caseId?: string;
  candidateId?: string;
  keyword: string;
  countryCode: "EG" | "SA";
  locationCode: 2818 | 2682;
  languageCode: "ar" | "en";
  device?: "desktop" | "mobile" | "unspecified";
  declaredIntent: "informational" | "commercial" | "transactional";
  partition: MarketDatasetPartition;
  serpEvidenceTimestamp: string;
  serpSnapshotRows: readonly MarketSerpSnapshotRow[];
  readonly [key: string]: unknown;
};

export type BlindedMarketReviewWorkbookCase = {
  anonymousCaseId: string;
  keyword: string;
  countryCode: "EG" | "SA";
  locationCode: 2818 | 2682;
  languageCode: "ar" | "en";
  device: "desktop" | "mobile" | "unspecified";
  declaredIntent: "informational" | "commercial" | "transactional";
  serpEvidenceTimestamp: string;
  serpSnapshotRows: MarketSerpSnapshotRow[];
  ordinalRating: null;
  abstained: false;
  evidenceSufficient: null;
  reviewerConfidence: null;
  rationale: "";
};

export type BlindedMarketReviewWorkbook = {
  protocolVersion: "market-level-human-review-v1";
  reviewerIndex: 1 | 2 | 3;
  reviewerId: string;
  cases: BlindedMarketReviewWorkbookCase[];
  workbookSha256: string;
};

export const BLINDED_MARKET_WORKBOOK_FORBIDDEN_KEYS = new Set([
  "score",
  "experimentalScore",
  "numericKd",
  "partition",
  "competitionStratum",
  "mangoolsKd",
  "serankingKd",
  "oprScore",
  "peerRatings",
  "projectId",
  "targetDomain",
  "gscProperty",
]);

const ALLOWED_CASE_KEYS = new Set([
  "anonymousCaseId",
  "keyword",
  "countryCode",
  "locationCode",
  "languageCode",
  "device",
  "declaredIntent",
  "serpEvidenceTimestamp",
  "serpSnapshotRows",
  "ordinalRating",
  "abstained",
  "evidenceSufficient",
  "reviewerConfidence",
  "rationale",
]);
const ALLOWED_SERP_ROW_KEYS = new Set([
  "rank",
  "url",
  "domain",
  "title",
  "wordCount",
  "h1Matched",
]);

const serpRowSchema = z.strictObject({
  rank: z.number().int().min(1),
  url: z.string().trim().min(1),
  domain: z.string().trim().min(1),
  title: z.string(),
  wordCount: z.number().int().min(0),
  h1Matched: z.boolean(),
});

const sourceCaseSchema = z
  .looseObject({
    caseId: z.string().trim().min(1).optional(),
    candidateId: z.string().trim().min(1).optional(),
    keyword: z.string().trim().min(1).max(240),
    countryCode: z.enum(["EG", "SA"]),
    locationCode: z.union([z.literal(2818), z.literal(2682)]),
    languageCode: z.enum(["ar", "en"]),
    device: z.enum(["desktop", "mobile", "unspecified"]).default("unspecified"),
    declaredIntent: z.enum(["informational", "commercial", "transactional"]),
    partition: z.enum(["development", "calibration", "holdout"]),
    serpEvidenceTimestamp: z
      .string()
      .trim()
      .min(1)
      .refine(isValidIsoTimestamp, "invalid_iso_timestamp"),
    serpSnapshotRows: z.array(serpRowSchema),
  })
  .refine(
    (item) => Boolean(item.caseId ?? item.candidateId),
    "caseId required",
  );

function assertNoForbiddenKeys(node: unknown, path: string): void {
  if (Array.isArray(node)) {
    node.forEach((child, index) =>
      assertNoForbiddenKeys(child, `${path}[${index}]`),
    );
    return;
  }
  if (!isRecord(node)) return;
  for (const [key, value] of Object.entries(node)) {
    if (BLINDED_MARKET_WORKBOOK_FORBIDDEN_KEYS.has(key)) {
      throw new Error(
        `Forbidden blinded workbook leakage key "${key}" at ${path}`,
      );
    }
    assertNoForbiddenKeys(value, `${path}.${key}`);
  }
}

export function assertBlindedWorkbookClean(workbook: unknown): void {
  assertNoForbiddenKeys(workbook, "workbook");
  if (!isRecord(workbook) || !Array.isArray(workbook.cases)) {
    throw new Error("Blinded workbook must contain a cases array");
  }
  const cases: unknown[] = workbook.cases;
  for (const rawCase of cases) {
    if (!isRecord(rawCase))
      throw new Error("Blinded workbook case must be an object");
    for (const key of Object.keys(rawCase)) {
      if (!ALLOWED_CASE_KEYS.has(key)) {
        throw new Error(`Forbidden blinded workbook case field "${key}"`);
      }
    }
    if (
      rawCase.ordinalRating !== null ||
      rawCase.abstained !== false ||
      rawCase.evidenceSufficient !== null ||
      rawCase.reviewerConfidence !== null ||
      rawCase.rationale !== ""
    ) {
      throw new Error("Blinded workbook ratings must be blank");
    }
    if (!Array.isArray(rawCase.serpSnapshotRows)) {
      throw new Error("Blinded workbook serpSnapshotRows must be an array");
    }
    const rows: unknown[] = rawCase.serpSnapshotRows;
    for (const row of rows) {
      if (!isRecord(row))
        throw new Error("SERP snapshot row must be an object");
      for (const key of Object.keys(row)) {
        if (!ALLOWED_SERP_ROW_KEYS.has(key)) {
          throw new Error(`Forbidden blinded SERP row field "${key}"`);
        }
      }
    }
  }
}

function reviewerOrder<T extends { anonymousCaseId: string }>(
  cases: readonly T[],
  seed: number,
  reviewerIndex: 1 | 2 | 3,
  usedOrders: Set<string>,
): T[] {
  if (cases.length <= 1) return [...cases];
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const mixedSeed = (seed + reviewerIndex * 10_007 + attempt * 7_919) >>> 0;
    const ordered = shuffleDeterministic(
      cases,
      createMulberry32Seeder(mixedSeed),
    );
    const orderKey = ordered.map((item) => item.anonymousCaseId).join("|");
    if (!usedOrders.has(orderKey)) {
      usedOrders.add(orderKey);
      return ordered;
    }
  }
  const offset = reviewerIndex % cases.length;
  return [...cases.slice(offset), ...cases.slice(0, offset)];
}

export function packageBlindedMarketReviewWorkbooks(
  cases: readonly MarketReviewCaseInput[],
  options: { seed: number; reviewerIds: readonly [string, string, string] },
) {
  const parsed = cases
    .map((item) => sourceCaseSchema.parse(item))
    .toSorted((a, b) =>
      (a.caseId ?? a.candidateId ?? "").localeCompare(
        b.caseId ?? b.candidateId ?? "",
      ),
    );
  const resolvedCaseIds = parsed.map(
    (item) => item.caseId ?? item.candidateId ?? "",
  );
  if (new Set(resolvedCaseIds).size !== resolvedCaseIds.length) {
    throw new Error("duplicate source caseId");
  }
  const sealedEntries = parsed.map((item, index) => ({
    anonymousCaseId: `MLKD-${String(index + 1).padStart(4, "0")}`,
    caseId: item.caseId ?? item.candidateId ?? "",
    partition: item.partition,
  }));
  const baseCases: BlindedMarketReviewWorkbookCase[] = parsed.map(
    (item, index) => ({
      anonymousCaseId: `MLKD-${String(index + 1).padStart(4, "0")}`,
      keyword: item.keyword,
      countryCode: item.countryCode,
      locationCode: item.locationCode,
      languageCode: item.languageCode,
      device: item.device,
      declaredIntent: item.declaredIntent,
      serpEvidenceTimestamp: item.serpEvidenceTimestamp,
      serpSnapshotRows: item.serpSnapshotRows
        .map((row) => ({
          rank: row.rank,
          url: row.url,
          domain: row.domain,
          title: row.title,
          wordCount: row.wordCount,
          h1Matched: row.h1Matched,
        }))
        .toSorted((a, b) => a.rank - b.rank),
      ordinalRating: null,
      abstained: false,
      evidenceSufficient: null,
      reviewerConfidence: null,
      rationale: "",
    }),
  );
  const usedOrders = new Set<string>();
  const workbooks = ([1, 2, 3] as const).map((reviewerIndex) => {
    const reviewerId = options.reviewerIds[reviewerIndex - 1];
    const orderedCases = reviewerOrder(
      baseCases,
      options.seed,
      reviewerIndex,
      usedOrders,
    );
    const unsigned = {
      protocolVersion: "market-level-human-review-v1" as const,
      reviewerIndex,
      reviewerId,
      cases: orderedCases,
    };
    const workbook: BlindedMarketReviewWorkbook = {
      ...unsigned,
      workbookSha256: sha256Canonical(unsigned),
    };
    assertBlindedWorkbookClean(workbook);
    return workbook;
  });
  return {
    protocolVersion: MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.protocolVersion,
    reviewerCount: 3 as const,
    workbooks,
    sealedKey: {
      entries: sealedEntries,
      byAnonymousCaseId: Object.fromEntries(
        sealedEntries.map((entry) => [
          entry.anonymousCaseId,
          { caseId: entry.caseId, partition: entry.partition },
        ]),
      ),
      byCaseId: Object.fromEntries(
        sealedEntries.map((entry) => [
          entry.caseId,
          {
            anonymousCaseId: entry.anonymousCaseId,
            partition: entry.partition,
          },
        ]),
      ),
    },
  };
}
