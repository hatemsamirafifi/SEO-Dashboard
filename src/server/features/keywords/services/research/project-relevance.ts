import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  normalizeArabicKeyword,
  scoreKeywordRelevance,
  type KeywordMatchType,
  type KeywordRelevanceTier,
} from "@/shared/keyword-relevance";
import { normalizeSerperQuery } from "@/server/lib/serper/autocomplete";
import type { KeywordIntent } from "@/types/keywords";
import {
  addTextTokens,
  detectIntentFromText,
  extractNormalizedTokens,
  GENERIC_MISMATCH_MODIFIERS,
} from "./project-relevance-lexicon";

export type ProjectRelevanceCategory =
  | "direct_commercial"
  | "transactional"
  | "informational"
  | "broader_topical"
  | "low_relevance"
  | "unknown";

export type ProjectRelevanceResult = {
  category: ProjectRelevanceCategory;
  legacyCategory:
    | "directly_relevant"
    | "broader_related"
    | "competitor_opportunity"
    | "low_confidence";
  relevanceScore: number;
  relevanceTier: KeywordRelevanceTier;
  matchType: KeywordMatchType;
  intent: KeywordIntent;
  explanation: string;
  matchedSignals: string[];
  mismatchSignals: string[];
  overridden: boolean;
};

export type ProjectRelevanceContext = {
  projectId: string;
  organizationId: string;
  domain: string | null;
  businessTokens: Set<string>;
  pageTokens: Set<string>;
  savedKeywordTokens: Set<string>;
  overrides: Map<string, ProjectRelevanceCategory>;
};

const overridesRecordSchema = z.record(
  z.string(),
  z.enum([
    "direct_commercial",
    "transactional",
    "informational",
    "broader_topical",
    "low_relevance",
    "unknown",
  ]),
);

function relevanceOverrideCacheKey(
  organizationId: string,
  projectId: string,
): string {
  return `relevance:overrides:org=${organizationId}:proj=${projectId}`;
}

export async function loadProjectRelevanceOverrides(input: {
  organizationId: string;
  projectId: string;
}): Promise<Map<string, ProjectRelevanceCategory>> {
  const out = new Map<string, ProjectRelevanceCategory>();
  try {
    const { getCached } = await import("@/server/lib/r2-cache");
    const raw = await getCached(
      relevanceOverrideCacheKey(input.organizationId, input.projectId),
    );
    const parsed = overridesRecordSchema.safeParse(raw);
    if (parsed.success) {
      for (const [k, v] of Object.entries(parsed.data)) {
        out.set(k, v);
      }
    }
  } catch {
    // best effort when R2 binding unavailable
  }
  return out;
}

export async function saveProjectRelevanceOverride(input: {
  organizationId: string;
  projectId: string;
  keyword: string;
  category: ProjectRelevanceCategory | null;
}): Promise<Record<string, ProjectRelevanceCategory>> {
  const canonical = normalizeSerperQuery(input.keyword).toLowerCase();
  const overrides = await loadProjectRelevanceOverrides(input);
  if (!input.category) {
    overrides.delete(canonical);
  } else {
    overrides.set(canonical, input.category);
  }
  const obj = Object.fromEntries(overrides.entries());
  try {
    const { setCached } = await import("@/server/lib/r2-cache");
    await setCached(
      relevanceOverrideCacheKey(input.organizationId, input.projectId),
      obj,
      90 * 86400,
    );
  } catch {
    // best effort when R2 binding unavailable
  }
  return obj;
}

export async function loadProjectRelevanceContext(input: {
  projectId: string;
  organizationId: string;
}): Promise<ProjectRelevanceContext> {
  const overrides = await loadProjectRelevanceOverrides(input);
  const businessTokens = new Set<string>();
  const pageTokens = new Set<string>();
  const savedKeywordTokens = new Set<string>();
  let domain: string | null = null;

  if (!process.env.VITEST) {
    try {
      const [{ db }, schema] = await Promise.all([
        import("@/db"),
        import("@/db/schema"),
      ]);
      const [
        projRows,
        profileRows,
        memoryRows,
        savedRows,
        trackedRows,
        auditRows,
      ] = await Promise.all([
        db
          .select({
            name: schema.projects.name,
            domain: schema.projects.domain,
          })
          .from(schema.projects)
          .where(eq(schema.projects.id, input.projectId))
          .limit(1),
        db
          .select({ notes: schema.projectClientProfiles.notes })
          .from(schema.projectClientProfiles)
          .where(eq(schema.projectClientProfiles.projectId, input.projectId))
          .limit(1),
        db
          .select({ content: schema.samProjectMemory.content })
          .from(schema.samProjectMemory)
          .where(eq(schema.samProjectMemory.projectId, input.projectId))
          .limit(2),
        db
          .select({ keyword: schema.savedKeywords.keyword })
          .from(schema.savedKeywords)
          .where(eq(schema.savedKeywords.projectId, input.projectId))
          .limit(100),
        db
          .select({ keyword: schema.rankTrackingKeywords.keyword })
          .from(schema.rankTrackingKeywords)
          .innerJoin(
            schema.rankTrackingConfigs,
            eq(
              schema.rankTrackingKeywords.configId,
              schema.rankTrackingConfigs.id,
            ),
          )
          .where(eq(schema.rankTrackingConfigs.projectId, input.projectId))
          .limit(100),
        db
          .select({
            title: schema.auditPages.title,
            h1Text: schema.auditPages.h1Text,
            metaDescription: schema.auditPages.metaDescription,
          })
          .from(schema.auditPages)
          .innerJoin(
            schema.audits,
            eq(schema.auditPages.auditId, schema.audits.id),
          )
          .where(eq(schema.audits.projectId, input.projectId))
          .orderBy(desc(schema.audits.startedAt))
          .limit(35),
      ]);

      domain = projRows[0]?.domain ?? null;
      addTextTokens(
        businessTokens,
        projRows[0]?.name,
        profileRows[0]?.notes,
        ...memoryRows.map((m) => m.content),
      );
      addTextTokens(
        savedKeywordTokens,
        ...[...savedRows, ...trackedRows].map((s) => s.keyword),
      );
      addTextTokens(
        pageTokens,
        ...auditRows.flatMap((p) => [p.title, p.h1Text, p.metaDescription]),
      );
    } catch {
      // gracefully degrade to lexical + seed overlap if DB context unavailable
    }
  }

  return {
    projectId: input.projectId,
    organizationId: input.organizationId,
    domain,
    businessTokens,
    pageTokens,
    savedKeywordTokens,
    overrides,
  };
}

function mapCategoryToLegacy(
  category: ProjectRelevanceCategory,
  hasCompetitorSource: boolean,
): {
  legacyCategory: ProjectRelevanceResult["legacyCategory"];
  tier: KeywordRelevanceTier;
} {
  switch (category) {
    case "direct_commercial":
    case "transactional":
      return { legacyCategory: "directly_relevant", tier: "high" };
    case "informational":
    case "broader_topical":
      return {
        legacyCategory: hasCompetitorSource
          ? "competitor_opportunity"
          : "broader_related",
        tier: "medium",
      };
    default:
      return {
        legacyCategory: hasCompetitorSource
          ? "competitor_opportunity"
          : "low_confidence",
        tier: "low",
      };
  }
}

export function classifyProjectKeywordRelevance(input: {
  keyword: string;
  seedKeyword: string;
  languageCode: string;
  hasCompetitorSource: boolean;
  context?: ProjectRelevanceContext;
}): ProjectRelevanceResult {
  const ctx = input.context;
  const canonical = normalizeSerperQuery(input.keyword).toLowerCase();
  const intent = detectIntentFromText(input.keyword);
  const lexical = input.seedKeyword.trim()
    ? scoreKeywordRelevance(
        input.keyword,
        input.seedKeyword,
        input.languageCode,
      )
    : {
        relevanceScore: 50,
        relevanceTier: "medium" as KeywordRelevanceTier,
        matchType: "related" as KeywordMatchType,
      };

  const overrideCat = ctx?.overrides.get(canonical);
  if (overrideCat) {
    const mapped = mapCategoryToLegacy(overrideCat, input.hasCompetitorSource);
    return {
      category: overrideCat,
      legacyCategory: mapped.legacyCategory,
      relevanceScore:
        mapped.tier === "high" ? 95 : mapped.tier === "medium" ? 65 : 20,
      relevanceTier: mapped.tier,
      matchType: lexical.matchType,
      intent,
      explanation: `User-pinned relevance category override: ${overrideCat}.`,
      matchedSignals: ["user_override"],
      mismatchSignals: [],
      overridden: true,
    };
  }

  const candNorm = normalizeArabicKeyword(input.keyword);
  const candTokens = extractNormalizedTokens(input.keyword);

  const mismatchSignals: string[] = [];
  for (const mod of GENERIC_MISMATCH_MODIFIERS) {
    if (!candNorm.includes(normalizeArabicKeyword(mod))) continue;
    const modTokens = extractNormalizedTokens(mod);
    const inProjectVocab = modTokens.some(
      (t) =>
        ctx?.businessTokens.has(t) ||
        ctx?.savedKeywordTokens.has(t) ||
        ctx?.pageTokens.has(t),
    );
    if (!inProjectVocab) {
      mismatchSignals.push(`off_business_modifier:${mod}`);
    }
  }

  if (mismatchSignals.length > 0) {
    const mapped = mapCategoryToLegacy(
      "low_relevance",
      input.hasCompetitorSource,
    );
    return {
      category: "low_relevance",
      legacyCategory: mapped.legacyCategory,
      relevanceScore: Math.min(25, lexical.relevanceScore),
      relevanceTier: "low",
      matchType: lexical.matchType,
      intent: intent === "unknown" ? "informational" : intent,
      explanation: `Downgraded despite lexical overlap: off-business modifier (${mismatchSignals.join(", ")}) absent from project context.`,
      matchedSignals: [],
      mismatchSignals,
      overridden: false,
    };
  }

  const matchedSignals: string[] = [];
  if (lexical.relevanceTier === "high") {
    matchedSignals.push(`seed_${lexical.matchType}`);
  }
  const projectMatches = candTokens.filter(
    (t) =>
      ctx?.businessTokens.has(t) ||
      ctx?.savedKeywordTokens.has(t) ||
      ctx?.pageTokens.has(t),
  );
  if (projectMatches.length > 0) {
    matchedSignals.push(
      `project_context:${projectMatches.slice(0, 3).join(",")}`,
    );
  }

  if (
    !input.seedKeyword.trim() &&
    projectMatches.length === 0 &&
    !input.hasCompetitorSource
  ) {
    const mapped = mapCategoryToLegacy("unknown", false);
    return {
      category: "unknown",
      legacyCategory: mapped.legacyCategory,
      relevanceScore: 30,
      relevanceTier: mapped.tier,
      matchType: "related",
      intent,
      explanation: "Insufficient seed or project context overlap.",
      matchedSignals,
      mismatchSignals,
      overridden: false,
    };
  }

  let category: ProjectRelevanceCategory = "low_relevance";
  let score = lexical.relevanceScore;
  const hasStrongSignal =
    lexical.relevanceTier === "high" || projectMatches.length > 0;
  if (intent === "transactional" && hasStrongSignal) {
    category = "transactional";
    score = Math.max(score, 85);
  } else if (intent === "informational" && hasStrongSignal) {
    category = "informational";
    score = Math.max(score, 80);
  } else if (
    lexical.relevanceTier === "high" &&
    (intent === "commercial" ||
      lexical.matchType === "exact" ||
      projectMatches.length > 0)
  ) {
    category = "direct_commercial";
    score = Math.max(score, 84);
  } else if (hasStrongSignal || lexical.relevanceTier === "medium") {
    category = "broader_topical";
    score = Math.min(Math.max(score, 52), 79);
  }

  const mapped = mapCategoryToLegacy(category, input.hasCompetitorSource);
  const reasonMap: Record<ProjectRelevanceCategory, string> = {
    direct_commercial: `Matches seed (${lexical.matchType}) and commercial/project signals (${matchedSignals.join("; ")}).`,
    transactional: `Transactional intent aligned with project signals (${matchedSignals.join("; ")}).`,
    informational: `Informational opportunity aligned with project signals (${matchedSignals.join("; ")}).`,
    broader_topical: `Broader topical or competitor-adjacent term (${matchedSignals.join("; ") || "related market term"}).`,
    low_relevance: "Low lexical and business-context overlap.",
    unknown: "Insufficient context.",
  };

  return {
    category,
    legacyCategory: mapped.legacyCategory,
    relevanceScore: score,
    relevanceTier: mapped.tier,
    matchType: lexical.matchType,
    intent,
    explanation: reasonMap[category],
    matchedSignals,
    mismatchSignals,
    overridden: false,
  };
}
