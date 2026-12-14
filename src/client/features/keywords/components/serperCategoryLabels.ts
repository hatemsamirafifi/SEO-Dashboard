import type { ProjectRelevanceCategory } from "@/server/features/keywords/services/research/project-relevance";

export const CATEGORY_BADGE_STYLE: Record<ProjectRelevanceCategory, string> = {
  direct_commercial: "badge-success",
  transactional: "badge-primary",
  informational: "badge-info",
  broader_topical: "badge-warning",
  low_relevance: "badge-ghost opacity-70",
  unknown: "badge-ghost",
};

export const CATEGORY_LABEL: Record<ProjectRelevanceCategory, string> = {
  direct_commercial: "Direct Commercial",
  transactional: "Transactional",
  informational: "Informational",
  broader_topical: "Broader Topical",
  low_relevance: "Low Relevance",
  unknown: "Unknown",
};

export function parseCategoryOverride(
  val: string,
): ProjectRelevanceCategory | null {
  switch (val) {
    case "direct_commercial":
    case "transactional":
    case "informational":
    case "broader_topical":
    case "low_relevance":
    case "unknown":
      return val;
    default:
      return null;
  }
}
