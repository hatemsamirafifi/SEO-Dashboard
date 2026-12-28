// Provider-free, provenance-honest long-tail keyword intelligence for SAM-3.
//
// Discovers actionable long-tail keyword ideas even when GSC, GA4, SE Ranking,
// Google Keyword Planner, and DataForSEO are unavailable or depleted.
// NEVER fabricates searchVolume, keywordDifficulty, CPC, clicks, or rankings —
// unmeasured metrics are strictly `null` with explicit provenance tags.

import { tool } from "ai";
import { z } from "zod";
import { tokenizeTopics } from "./samWebResearchHelpers";

export type KeywordIdeaProvenance =
  | "measured_metric"
  | "cached_provider_metric"
  | "public_search_observation"
  | "first_party_observation"
  | "public_web_observation"
  | "ai_inferred_idea";

export type KeywordCommercialClass =
  | "commercial"
  | "transactional"
  | "informational"
  | "navigational";

export type LongTailKeywordIdea = {
  keyword: string;
  intent: KeywordCommercialClass;
  commercialClass: KeywordCommercialClass;
  topicCluster: string;
  contentFormat:
    | "guide"
    | "comparison"
    | "pricing_page"
    | "faq"
    | "checklist"
    | "how_to";
  suggestedTitle: string;
  existingOverlap: boolean;
  cannibalizationRisk: "none" | "low" | "medium" | "high";
  editorialPriority: "high" | "medium" | "low";
  searchVolume: null;
  keywordDifficulty: null;
  cpc: null;
  provenance: KeywordIdeaProvenance;
  sourceDetail: string;
};

const ARABIC_MODIFIERS: ReadonlyArray<{
  suffix: string;
  intent: KeywordCommercialClass;
  format: LongTailKeywordIdea["contentFormat"];
}> = [
  { suffix: "أسعار وتكلفة", intent: "commercial", format: "pricing_page" },
  { suffix: "أفضل أنواع", intent: "commercial", format: "comparison" },
  { suffix: "كيفية اختيار", intent: "informational", format: "guide" },
  { suffix: "دليل شامل للمبتدئين", intent: "informational", format: "guide" },
  { suffix: "مميزات وعيوب", intent: "commercial", format: "comparison" },
  { suffix: "الأسئلة الشائعة حول", intent: "informational", format: "faq" },
  { suffix: "مقارنة بين", intent: "commercial", format: "comparison" },
  { suffix: "خطوات تنفيذ", intent: "informational", format: "how_to" },
];

const ENGLISH_MODIFIERS: ReadonlyArray<{
  prefix: string;
  intent: KeywordCommercialClass;
  format: LongTailKeywordIdea["contentFormat"];
}> = [
  { prefix: "how to choose", intent: "informational", format: "guide" },
  {
    prefix: "cost and pricing for",
    intent: "commercial",
    format: "pricing_page",
  },
  { prefix: "best", intent: "commercial", format: "comparison" },
  { prefix: "complete guide to", intent: "informational", format: "guide" },
  { prefix: "pros and cons of", intent: "commercial", format: "comparison" },
  { prefix: "checklist for", intent: "informational", format: "checklist" },
  { prefix: "common mistakes with", intent: "informational", format: "guide" },
  { prefix: "vs alternatives", intent: "commercial", format: "comparison" },
];

function classifyIntent(keyword: string): KeywordCommercialClass {
  const lower = keyword.normalize("NFKC").toLowerCase();
  if (
    /\b(?:buy|order|book|hire|subscribe|quote|شراء|حجز|طلب|عرض سعر)\b/iu.test(
      lower,
    )
  ) {
    return "transactional";
  }
  if (
    /\b(?:best|price|cost|pricing|compare|comparison|vs|review|top|سعر|اسعار|أسعار|تكلفة|أفضل|افضل|مقارنة|مميزات وعيوب)\b/iu.test(
      lower,
    )
  ) {
    return "commercial";
  }
  if (
    /\b(?:login|sign in|official|contact|تسجيل|الموقع الرسمي)\b/iu.test(lower)
  ) {
    return "navigational";
  }
  return "informational";
}

function chooseFormat(
  keyword: string,
  intent: KeywordCommercialClass,
): LongTailKeywordIdea["contentFormat"] {
  const lower = keyword.toLowerCase();
  if (/price|cost|pricing|سعر|اسعار|أسعار|تكلفة/iu.test(lower))
    return "pricing_page";
  if (/compare|vs|best|مقارنة|أفضل|مميزات/iu.test(lower)) return "comparison";
  if (/faq|question|أسئلة|اسئلة/iu.test(lower)) return "faq";
  if (/checklist|قائمة/iu.test(lower)) return "checklist";
  if (/how|step|كيف|خطوات/iu.test(lower)) return "how_to";
  return intent === "commercial" ? "comparison" : "guide";
}

function isArabic(text: string): boolean {
  return /\p{Script=Arabic}/u.test(text);
}

export function extractLongTailKeywordIdeas(input: {
  seedTopics: readonly string[];
  existingHeadings?: readonly string[];
  competitorHeadings?: readonly string[];
  searchObservations?: readonly string[];
  firstPartyQueries?: readonly string[];
  language?: "ar" | "en" | "auto";
  maxIdeas?: number;
}): {
  ideas: LongTailKeywordIdea[];
  provenanceSummary: Record<KeywordIdeaProvenance, number>;
  metricsNote: string;
} {
  const maxIdeas = Math.min(80, Math.max(5, input.maxIdeas ?? 30));
  const existingTokenSet = tokenizeTopics(input.existingHeadings ?? []);
  const seen = new Set<string>();
  const ideas: LongTailKeywordIdea[] = [];

  const pushIdea = (
    rawKeyword: string,
    cluster: string,
    provenance: KeywordIdeaProvenance,
    sourceDetail: string,
    forcedFormat?: LongTailKeywordIdea["contentFormat"],
  ) => {
    const keyword = rawKeyword.replace(/\s+/g, " ").trim();
    if (!keyword || keyword.length < 4 || ideas.length >= maxIdeas) return;
    const key = keyword.normalize("NFKC").toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);

    const intent = classifyIntent(keyword);
    const tokens = tokenizeTopics([keyword]);
    let overlapHits = 0;
    for (const token of tokens) {
      if (existingTokenSet.has(token)) overlapHits += 1;
    }
    const ratio = tokens.size > 0 ? overlapHits / tokens.size : 0;
    const existingOverlap = ratio >= 0.7;
    const cannibalizationRisk: LongTailKeywordIdea["cannibalizationRisk"] =
      ratio >= 0.85
        ? "high"
        : ratio >= 0.65
          ? "medium"
          : ratio >= 0.4
            ? "low"
            : "none";
    const editorialPriority: LongTailKeywordIdea["editorialPriority"] =
      cannibalizationRisk === "high"
        ? "low"
        : provenance === "first_party_observation" ||
            provenance === "public_search_observation" ||
            intent === "commercial" ||
            intent === "transactional"
          ? "high"
          : "medium";
    const ar = isArabic(keyword);
    const format = forcedFormat ?? chooseFormat(keyword, intent);
    const suggestedTitle = ar
      ? `${keyword}: دليل عملي محدث`
      : `${keyword.charAt(0).toUpperCase()}${keyword.slice(1)}: Practical Guide`;

    ideas.push({
      keyword,
      intent,
      commercialClass: intent,
      topicCluster: cluster,
      contentFormat: format,
      suggestedTitle,
      existingOverlap,
      cannibalizationRisk,
      editorialPriority,
      searchVolume: null,
      keywordDifficulty: null,
      cpc: null,
      provenance,
      sourceDetail,
    });
  };

  for (const q of input.firstPartyQueries ?? []) {
    pushIdea(
      q,
      input.seedTopics[0] ?? "first_party",
      "first_party_observation",
      "GSC / first-party query observation",
    );
  }
  for (const q of input.searchObservations ?? []) {
    pushIdea(
      q,
      input.seedTopics[0] ?? "search",
      "public_search_observation",
      "Public search related/suggestion observation",
    );
  }
  for (const h of input.competitorHeadings ?? []) {
    if (h.split(/\s+/).length >= 2) {
      pushIdea(
        h,
        input.seedTopics[0] ?? "competitor_gap",
        "public_web_observation",
        "Observed on public competitor page heading",
      );
    }
  }
  for (const seed of input.seedTopics) {
    const cleanSeed = seed.trim();
    if (!cleanSeed) continue;
    const useArabic =
      input.language === "ar" ||
      (input.language !== "en" && isArabic(cleanSeed));
    if (useArabic) {
      for (const mod of ARABIC_MODIFIERS) {
        pushIdea(
          `${mod.suffix} ${cleanSeed}`,
          cleanSeed,
          "ai_inferred_idea",
          "Semantic long-tail expansion (no measured volume)",
          mod.format,
        );
      }
    } else {
      for (const mod of ENGLISH_MODIFIERS) {
        const phrase =
          mod.prefix === "vs alternatives"
            ? `${cleanSeed} vs alternatives`
            : `${mod.prefix} ${cleanSeed}`;
        pushIdea(
          phrase,
          cleanSeed,
          "ai_inferred_idea",
          "Semantic long-tail expansion (no measured volume)",
          mod.format,
        );
      }
    }
  }

  const provenanceSummary: Record<KeywordIdeaProvenance, number> = {
    measured_metric: 0,
    cached_provider_metric: 0,
    public_search_observation: 0,
    first_party_observation: 0,
    public_web_observation: 0,
    ai_inferred_idea: 0,
  };
  for (const idea of ideas) {
    provenanceSummary[idea.provenance] += 1;
  }

  return {
    ideas,
    provenanceSummary,
    metricsNote:
      "Numeric metrics (searchVolume, keywordDifficulty, cpc) are null because no measured provider data was supplied. Do not invent values.",
  };
}

export function buildExtractKeywordIdeasTool() {
  return tool({
    description:
      "Generate provenance-labeled long-tail keyword ideas without paid SEO providers, GSC, or GA4. Combines optional first-party queries, search observations, competitor headings, and semantic expansion with existing-content overlap checks. Never invents search volume, KD, or CPC.",
    inputSchema: z.object({
      seedTopics: z.array(z.string().min(2).max(120)).min(1).max(10),
      existingHeadings: z.array(z.string().max(200)).max(100).optional(),
      competitorHeadings: z.array(z.string().max(200)).max(100).optional(),
      searchObservations: z.array(z.string().max(200)).max(60).optional(),
      firstPartyQueries: z.array(z.string().max(200)).max(60).optional(),
      language: z.enum(["ar", "en", "auto"]).optional(),
      maxIdeas: z.number().int().min(5).max(80).optional(),
    }),
    execute: (args) => Promise.resolve(extractLongTailKeywordIdeas(args)),
  });
}
