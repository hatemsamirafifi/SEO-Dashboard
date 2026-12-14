/**
 * Official Mangools KWFinder Keyword Difficulty (0-100) scale helpers.
 *
 * Scale intervals documented by Mangools:
 * - 0..14:  Easy
 * - 15..29: Still Easy
 * - 30..49: Possible
 * - 50..69: Hard
 * - 70..84: Very Hard
 * - 85..100: Don't do it
 */
export type MangoolsDifficultyTier =
  | "easy"
  | "still_easy"
  | "possible"
  | "hard"
  | "very_hard"
  | "dont_do_it"
  | "unavailable";

export type MangoolsDifficultyMeta = {
  tier: MangoolsDifficultyTier;
  label: string;
  description: string;
};

export function getMangoolsDifficultyMeta(
  score: number | null | undefined,
): MangoolsDifficultyMeta {
  if (score === null || score === undefined || !Number.isFinite(score)) {
    return {
      tier: "unavailable",
      label: "Unavailable",
      description:
        "Provider did not return a difficulty score for this keyword.",
    };
  }

  const normalized = Math.max(0, Math.min(100, Math.round(score)));

  if (normalized <= 14) {
    return {
      tier: "easy",
      label: "Easy",
      description: "Go for it — very low competition on page 1.",
    };
  }
  if (normalized <= 29) {
    return {
      tier: "still_easy",
      label: "Still Easy",
      description: "Achievable with solid relevance and on-page SEO.",
    };
  }
  if (normalized <= 49) {
    return {
      tier: "possible",
      label: "Possible",
      description: "Needs quality content and targeted backlinks.",
    };
  }
  if (normalized <= 69) {
    return {
      tier: "hard",
      label: "Hard",
      description: "Competitors have strong authority and link profiles.",
    };
  }
  if (normalized <= 84) {
    return {
      tier: "very_hard",
      label: "Very Hard",
      description: "Established authoritative domains dominate the SERP.",
    };
  }
  return {
    tier: "dont_do_it",
    label: "Don't do it",
    description: "Extremely high authority & link barrier.",
  };
}

export function getMangoolsDifficultyLabel(
  score: number | null | undefined,
): string | null {
  if (score === null || score === undefined || !Number.isFinite(score)) {
    return null;
  }
  return getMangoolsDifficultyMeta(score).label;
}
