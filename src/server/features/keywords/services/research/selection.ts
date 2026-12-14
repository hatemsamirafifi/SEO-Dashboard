import { isExactKeywordMatch } from "@/shared/keyword-relevance";
import type { EnrichedKeyword } from "./helpers";
import type { ResearchKeywordsInput } from "@/types/schemas/keywords";

export type KeywordSource = Exclude<KeywordMode, "auto">;
export type KeywordMode = ResearchKeywordsInput["mode"];

/**
 * Where research rows actually came from. "google_ads" is not requestable as
 * a mode; it's the automatic source for countries Labs doesn't support.
 */
export type ResearchSource = KeywordSource | "google_ads" | "gsc" | "internal";

export const AUTO_KEYWORD_SOURCES: KeywordSource[] = [
  "suggestions",
  "ideas",
  "related",
];

export const MIN_NON_SEED_FOR_AUTO = 5;

export function countNonSeedKeywords(
  rows: EnrichedKeyword[],
  seedKeyword: string,
): number {
  return rows.filter((row) => !isExactKeywordMatch(row.keyword, seedKeyword))
    .length;
}

export function hasSufficientCoverage(
  rows: EnrichedKeyword[],
  seedKeyword: string,
  threshold: number = MIN_NON_SEED_FOR_AUTO,
): boolean {
  return countNonSeedKeywords(rows, seedKeyword) >= threshold;
}
