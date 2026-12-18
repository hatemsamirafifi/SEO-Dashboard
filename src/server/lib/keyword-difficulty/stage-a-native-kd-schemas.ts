/**
 * Constants, Arabic morphology alignment, schemas, types, and low-level
 * scoring primitives for Stage A Native KD (`stage-a-native-kd-models.ts`).
 */
import { z } from "zod";
import { normalizeArabicKeyword } from "@/shared/keyword-relevance";
import { clamp01, round4, scaleLogPressure01 } from "./phase-5b-math";

export const NATIVE_KD_CANDIDATE_A_VERSION =
  "native_serp_competition_v1" as const;
export const NATIVE_KD_CANDIDATE_B_VERSION =
  "opr_enhanced_competition_v1" as const;
export const BASELINE_TITLE_RELEVANCE_VERSION =
  "baseline_title_relevance_v1" as const;
export const BASELINE_DOMAIN_AUTHORITY_VERSION =
  "baseline_opr_domain_authority_v1" as const;

export const ENGINE_C_PIN = {
  status: "inactive_blocked" as const,
  activationAllowed: false as const,
  numericKd: null,
};

const STOPWORDS = new Set([
  "في",
  "من",
  "على",
  "الى",
  "عن",
  "مع",
  "هذا",
  "هذه",
  "او",
  "و",
  "ال",
  "ان",
  "ما",
  "لا",
  "بين",
  "فيما",
  "in",
  "on",
  "of",
  "for",
  "and",
  "or",
  "the",
  "to",
  "a",
  "an",
]);

function stemToken(token: string): string {
  if (/^[\u0600-\u06FF]+$/u.test(token)) {
    let s = token;
    for (const pre of ["وال", "بال", "كال", "فال", "لل", "ال"]) {
      if (s.startsWith(pre) && s.length - pre.length >= 3) {
        s = s.slice(pre.length);
        break;
      }
    }
    if (
      (s.startsWith("و") || s.startsWith("ب") || s.startsWith("ل")) &&
      s.length >= 5
    ) {
      s = s.slice(1);
    }
    for (const suf of ["ات", "ون", "ين", "ية", "يه", "هم", "ها", "كم", "ه"]) {
      if (s.endsWith(suf) && s.length - suf.length >= 3) {
        s = s.slice(0, -suf.length);
        break;
      }
    }
    return s;
  }
  const lower = token.toLowerCase();
  if (lower.endsWith("es") && lower.length >= 5) return lower.slice(0, -2);
  if (lower.endsWith("s") && lower.length >= 5) return lower.slice(0, -1);
  return lower;
}

export function normalizeArabicMorphologyTokens(text: string): string[] {
  return normalizeArabicKeyword(text)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stemToken)
    .filter((t) => t.length > 1);
}

export function scoreArabicTitleAlignment(
  keyword: string,
  text: string | null | undefined,
): {
  exactNormalizedPhrase: boolean;
  stemTokenOverlapRatio: number;
  alignment01: number;
} {
  const normKw = normalizeArabicKeyword(keyword);
  const normText = normalizeArabicKeyword(text ?? "");
  if (!normKw || !normText) {
    return {
      exactNormalizedPhrase: false,
      stemTokenOverlapRatio: 0,
      alignment01: 0,
    };
  }
  const exactNormalizedPhrase = normText.includes(normKw);
  const kwTokens = normalizeArabicMorphologyTokens(keyword);
  if (kwTokens.length === 0) {
    const score = exactNormalizedPhrase ? 1 : 0;
    return {
      exactNormalizedPhrase,
      stemTokenOverlapRatio: score,
      alignment01: score,
    };
  }
  const docTokens = normalizeArabicMorphologyTokens(text ?? "");
  const docSet = new Set(docTokens);
  let matched = 0;
  for (const kt of kwTokens) {
    if (
      docSet.has(kt) ||
      docTokens.some(
        (dt) =>
          dt.length >= 3 &&
          kt.length >= 3 &&
          (dt.includes(kt) || kt.includes(dt)),
      )
    ) {
      matched += 1;
    }
  }
  const stemTokenOverlapRatio = round4(matched / kwTokens.length);
  const alignment01 = round4(
    0.25 * (exactNormalizedPhrase ? 1 : 0) + 0.75 * stemTokenOverlapRatio,
  );
  return { exactNormalizedPhrase, stemTokenOverlapRatio, alignment01 };
}

export const stageAItemSchema = z.object({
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
  opr: z
    .object({
      found: z.boolean(),
      openPageRank: z.number().min(0).max(10).nullable(),
      globalRank: z.number().int().min(1).nullable(),
      authorityWeightedReferringDomains: z.number().int().min(0).nullable(),
      authorityScope: z.enum(["registered_domain", "subdomain_host"]),
      subdomainFound: z.boolean().optional(),
      subdomainOpenPageRank: z.number().min(0).max(10).nullable().optional(),
      subdomainGlobalRank: z.number().int().min(1).nullable().optional(),
    })
    .optional(),
});

export const stageANativeKdInputSchema = z.object({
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
  oprAsOf: z.string().nullable(),
  oprDerivedUseAuthorized: z.boolean().default(false),
  items: z.array(stageAItemSchema),
});

export type StageANativeKdInput = z.input<typeof stageANativeKdInputSchema>;
export type ParsedStageAInput = z.infer<typeof stageANativeKdInputSchema>;
export type ValidItem = ParsedStageAInput["items"][number];

export type FeatureContribution = {
  feature: string;
  rawValue: number | null;
  normalized01: number | null;
  baseWeight: number;
  effectiveWeight: number;
  weightedPoints: number;
  provenanceNote: string;
};

export function transformOpr01(opr: number): number {
  return clamp01(Math.pow(clamp01(opr / 10), 0.75));
}

export function computePageStructuralRowScore(
  keyword: string,
  ps: NonNullable<ValidItem["pageStructure"]>,
  fallbackTitle: string | null,
): number | null {
  if (ps.wordCount === null) return null;
  const h1Score = scoreArabicTitleAlignment(
    keyword,
    ps.h1Text ?? fallbackTitle,
  ).alignment01;
  const wordScore = scaleLogPressure01(ps.wordCount, 2500);
  const hasH1 = ps.h1Count !== null && ps.h1Count > 0 ? 1 : 0;
  const headingScore = clamp01(
    (hasH1 + Math.min(1, (ps.h2Count ?? 0) / 6)) / 2,
  );
  const markupScore =
    ((ps.hasCanonical ? 1 : 0) + (ps.hasStructuredData ? 1 : 0)) / 2;
  return round4(
    0.35 * h1Score + 0.3 * wordScore + 0.2 * headingScore + 0.15 * markupScore,
  );
}

export function computeFeatureCrowding(
  f: ParsedStageAInput["serpFeatures"],
): number {
  return round4(
    clamp01(
      (f.hasAds ? 0.25 : 0) +
        (f.hasLocalPack ? 0.2 : 0) +
        (f.hasShopping ? 0.2 : 0) +
        (f.hasAiOverview ? 0.2 : 0) +
        (f.hasFeaturedSnippet ? 0.1 : 0) +
        (f.hasKnowledgeGraph ? 0.05 : 0),
    ),
  );
}
