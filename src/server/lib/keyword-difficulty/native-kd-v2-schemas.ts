/**
 * Schemas, licensing determinations, weights, and types for Native KD v2
 * (`native-kd-v2-models.ts`).
 */
import { z } from "zod";
import { rankDecayWeight } from "./phase-5b-math";

export const NATIVE_KD_SERP_V2_VERSION = "native_serp_competition_v2" as const;
export const NATIVE_KD_OPR_V2_VERSION = "native_opr_enhanced_v2" as const;

/** Transparent licensing determinations — no implied permission is invented. */
export const NATIVE_KD_LICENSING_DECISION = {
  serper: {
    termsUrl: "https://serper.dev/terms",
    status: "permitted_internal_ephemeral_and_bounded_derived" as const,
    allowRawMirroring: false as const,
    allowExternalAiTransmission: false as const,
    notes: [
      "Published terms prohibit mirroring serper.dev materials and external AI transmission of returned payloads.",
      "OpenSEO keeps only bounded derived evidence (rank, title, URL, page structure) for internal scoring: no raw mirror, no external AI transmission.",
    ],
  },
  openPageRank: {
    termsUrl: "https://keywordseverywhere.com/terms.html",
    docsUrl: "https://keywordseverywhere.com/openpagerank/docs",
    methodologyUrl: "https://keywordseverywhere.com/openpagerank/methodology",
    status: "licensing_unresolved_derived_scoring_gated" as const,
    oprDerivedScoringAllowed: false as const,
    allowRawDomainDisplaySeparate: true as const,
    allowPersistentMirror: false as const,
    notes: [
      "Keywords Everywhere Terms (Section 5, 2023-05-30) retain provider IP without an explicit derivative-scoring grant.",
      "Derived OPR scoring stays gated behind `oprDerivedUseAuthorized`; raw domain display stays a separate capability.",
      "Processing stays request-scoped; OpenSEO never builds a persistent multi-release mirror.",
    ],
  },
  openWebGraphAlternative: {
    evaluated: true as const,
    source: "Common Crawl host-level web graph",
    practicalToSelfHostInWorker: false as const,
    decision: "deferred_open_web_graph_infra_out_of_scope" as const,
    note: "Common Crawl raw graph processing exceeds Cloudflare Worker/zero-paid-infra constraints; keep OPR gated.",
  },
} as const;

export const SERP_FEATURE_PROVENANCE_STATES = [
  "detected",
  "explicitly_absent",
  "not_returned",
  "unsupported",
  "unverified",
] as const;
export type SerpFeatureProvenanceState =
  (typeof SERP_FEATURE_PROVENANCE_STATES)[number];

export const NATIVE_KD_SERP_FEATURE_KEYS = [
  "ads",
  "aiOverview",
  "localPack",
  "shopping",
  "featuredSnippet",
  "knowledgeGraph",
] as const;
export type NativeKdSerpFeatureKey =
  (typeof NATIVE_KD_SERP_FEATURE_KEYS)[number];

/** Five explicit states; unknown states are never coerced to `false`. */
export const serpFeatureProvenanceSchema = z.object({
  ads: z.enum(SERP_FEATURE_PROVENANCE_STATES),
  aiOverview: z.enum(SERP_FEATURE_PROVENANCE_STATES),
  localPack: z.enum(SERP_FEATURE_PROVENANCE_STATES),
  shopping: z.enum(SERP_FEATURE_PROVENANCE_STATES),
  featuredSnippet: z.enum(SERP_FEATURE_PROVENANCE_STATES),
  knowledgeGraph: z.enum(SERP_FEATURE_PROVENANCE_STATES),
});

export const nativeKdV2ItemSchema = z.object({
  rank: z.number().int().min(1).max(20),
  url: z.string(),
  title: z.string().nullable().optional(),
  inferredResultIntent: z
    .enum(["informational", "commercial", "transactional", "mixed"])
    .nullable()
    .optional(),
  pageStructure: z
    .object({
      wordCount: z.number().int().min(0).nullable(),
      h1Text: z.string().nullable(),
      h1Count: z.number().int().min(0).nullable(),
      h2Count: z.number().int().min(0).nullable(),
      hasCanonical: z.boolean().nullable(),
      hasStructuredData: z.boolean().nullable(),
      internalLinkCount: z.number().int().min(0).nullable(),
      externalLinkCount: z.number().int().min(0).nullable(),
    })
    .optional(),
  opr: z
    .object({
      found: z.boolean(),
      openPageRank: z.number().min(0).max(10).nullable(),
      globalRank: z.number().int().min(1).nullable(),
      authorityWeightedReferringDomains: z.number().int().min(0).nullable(),
      authorityScope: z.enum(["registered_domain", "subdomain_host"]),
      graphReleaseDate: z.string().nullable().optional(),
      subdomainFound: z.boolean().optional(),
      subdomainOpenPageRank: z.number().min(0).max(10).nullable().optional(),
      subdomainGlobalRank: z.number().int().min(1).nullable().optional(),
      subdomainAuthorityScope: z
        .enum(["registered_domain", "subdomain_host"])
        .optional(),
    })
    .optional(),
});

export const nativeKdV2InputSchema = z.object({
  keyword: z.string().min(1),
  locationCode: z.union([z.literal(2818), z.literal(2682)]),
  languageCode: z.enum(["ar", "en"]),
  declaredIntent: z.enum(["informational", "commercial", "transactional"]),
  serpObservedAt: z.string().nullable(),
  serperDeviceProvenance: z.enum([
    "default_unverified_no_device_param",
    "verified_desktop",
    "verified_mobile",
  ]),
  serpFeatureProvenance: serpFeatureProvenanceSchema,
  oprAsOf: z.string().nullable(),
  oprDerivedUseAuthorized: z.boolean().default(false),
  items: z.array(nativeKdV2ItemSchema),
});

export type NativeKdV2Input = z.input<typeof nativeKdV2InputSchema>;
export type ParsedV2Input = z.infer<typeof nativeKdV2InputSchema>;
export type V2Item = ParsedV2Input["items"][number];
export type PageStructure = NonNullable<V2Item["pageStructure"]>;
export type SerpFeatureName =
  | "titleH1Relevance01"
  | "intentSatisfaction01"
  | "pageSpecificityStructure01"
  | "topSlotCompetitionIntensity01"
  | "serpDomainConcentration01";

export type NativeKdAbstentionReason =
  | "ABSTAIN_INSUFFICIENT_SERP_EVIDENCE"
  | "ABSTAIN_INSUFFICIENT_PAGE_EVIDENCE"
  | "ABSTAIN_LOW_PAGE_STRUCTURE_COVERAGE"
  | "ABSTAIN_OPR_LICENSING_GATED"
  | "ABSTAIN_LOW_OPR_COVERAGE";

/** Sums to exactly 1.00; documented priors, never fitted to Stage A labels. */
export const NATIVE_KD_SERP_V2_WEIGHTS: Record<SerpFeatureName, number> = {
  titleH1Relevance01: 0.26,
  intentSatisfaction01: 0.2,
  pageSpecificityStructure01: 0.22,
  topSlotCompetitionIntensity01: 0.2,
  serpDomainConcentration01: 0.12,
};

export const SERP_FEATURE_ORDER: readonly SerpFeatureName[] = [
  "titleH1Relevance01",
  "intentSatisfaction01",
  "pageSpecificityStructure01",
  "topSlotCompetitionIntensity01",
  "serpDomainConcentration01",
];

export const SERP_FEATURE_NOTES: Record<SerpFeatureName, string> = {
  titleH1Relevance01:
    "Rank-decay weighted SERP title + H1 alignment; an absent H1 falls back to the title without penalty",
  intentSatisfaction01:
    "Rank-decay weighted declared-intent vs observed result-intent alignment (mixed counts as 0.5)",
  pageSpecificityStructure01:
    "Observable page structure only (H1 topical alignment, ~900-word sufficiency, internal-link discipline, canonical/H1 presence); NOT backlink authority",
  topSlotCompetitionIntensity01:
    "Top-3-weighted concentration of relevant, intent-aligned, dedicated deep pages (not domain count)",
  serpDomainConcentration01:
    "Rank-weighted registered-domain HHI + repeated-domain appearance share (URL depth carries no weight)",
};

export const ENGINE_C_PIN = {
  status: "inactive_blocked" as const,
  activationAllowed: false as const,
  numericKd: null,
};

/** OPR runs 0-10; keep the winsor fence inside that scale so it actually bites. */
export const OPR_WINSOR_FLOOR = 2;
export const TOP10_WEIGHT_SUM = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].reduce(
  (sum, rank) => sum + rankDecayWeight(rank),
  0,
);
export const CONFIDENCE_EXPLANATION =
  "Confidence measures evidence completeness (SERP rows + fetched page structure + intent coverage), NOT prediction accuracy and NOT the probability that the score is correct.";
