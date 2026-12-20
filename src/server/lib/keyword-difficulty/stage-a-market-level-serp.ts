/**
 * Market-Level Native KD strict schemas and evaluator (Candidate A engine only).
 *
 * Strictly market-level — never personalized/website-specific ranking probability.
 * Rejects all OPR / project / user / target-domain / GSC inputs. Engine C stays
 * pinned `inactive_blocked`. Never calls `scoreCandidateBComponents` or
 * `oprDomainAuthority`.
 */
import { z } from "zod";
import { round2 } from "./phase-5b-math";
import { scoreCandidateAComponents } from "./stage-a-candidate-scoring";
import {
  ENGINE_C_PIN,
  NATIVE_KD_CANDIDATE_A_VERSION,
  type ParsedStageAInput,
} from "./stage-a-native-kd-schemas";

export const marketLevelSerpV1ItemSchema = z.strictObject({
  rank: z.number().int().min(1).max(20),
  url: z.string().nullable(),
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
});

export const marketLevelSerpV1InputSchema = z.strictObject({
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
  serpFeatures: z.object({
    hasAds: z.boolean().default(false),
    hasLocalPack: z.boolean().default(false),
    hasShopping: z.boolean().default(false),
    hasAiOverview: z.boolean().default(false),
    hasKnowledgeGraph: z.boolean().default(false),
    hasFeaturedSnippet: z.boolean().default(false),
  }),
  items: z.array(marketLevelSerpV1ItemSchema),
});

export type MarketLevelSerpV1Input = z.input<
  typeof marketLevelSerpV1InputSchema
>;

export function evaluateMarketLevelNativeSerpV1(
  rawInput: MarketLevelSerpV1Input,
) {
  const parsed = marketLevelSerpV1InputSchema.parse(rawInput);
  const validRows = parsed.items.filter(
    (i) => typeof i.url === "string" && i.url.trim().length > 0,
  );

  const parsedForA: ParsedStageAInput = {
    ...parsed,
    oprAsOf: null,
    oprDerivedUseAuthorized: false,
    items: validRows.map((row) => ({
      ...row,
      opr: undefined,
    })),
  };

  const a = scoreCandidateAComponents(parsedForA, validRows);

  return {
    keyword: parsed.keyword,
    locationCode: parsed.locationCode,
    languageCode: parsed.languageCode,
    declaredIntent: parsed.declaredIntent,
    serpObservedAt: parsed.serpObservedAt,
    serperDeviceProvenance: parsed.serperDeviceProvenance,
    construct: "general_market_level_competition" as const,
    version: NATIVE_KD_CANDIDATE_A_VERSION,
    oprIndependent: true as const,
    projectIndependent: true as const,
    isValidatedKd: false as const,
    engineCState: ENGINE_C_PIN,
    score: a.score,
    abstained: !a.canScoreA,
    abstentionReason: a.canScoreA
      ? null
      : ("ABSTAIN_INSUFFICIENT_SERP_POSITIONS" as const),
    evidenceConfidence01: a.confidence01,
    pageStructureCoveragePct: round2(a.pageCov * 100),
    rootUrlShare01: a.rootUrlShare01,
    deepPageShare01: a.deepPageShare01,
    contributions: a.contributions,
  };
}
