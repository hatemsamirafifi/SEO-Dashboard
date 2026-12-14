/**
 * Phase 5B — Deterministic Statistical & Text Normalization Primitives.
 *
 * Pure helpers for quantiles, rank-decay weighting, outlier-resistant Winsorized
 * aggregation, monotone log scaling, and Arabic-aware title relevance.
 */
import { normalizeArabicKeyword } from "@/shared/keyword-relevance";

const ARABIC_STOPWORDS = new Set([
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
]);

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

export function clamp0To100(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 100 ? 100 : value;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Smooth, strictly monotone `[0, 1)` transformation preserving `0 -> 0` while
 * compressing extreme backlink outliers (`log1p`) and preventing abrupt plateaus.
 */
export function scaleLogPressure01(raw: number, cap: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  const logRaw = Math.log1p(raw);
  const logCap = Math.log1p(Math.max(1, cap));
  const core = Math.min(1, logRaw / logCap);
  const tail = logRaw / (logRaw + logCap);
  return clamp01(0.92 * core + 0.08 * tail);
}

export function quantile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].toSorted((a, b) => a - b);
  if (sorted.length === 1) return sorted[0] ?? null;
  const pos = clamp01(q) * (sorted.length - 1);
  const base = Math.floor(pos);
  const rest = pos - base;
  const low = sorted[base];
  const high = sorted[base + 1];
  if (low === undefined) return null;
  if (high === undefined) return low;
  return low + rest * (high - low);
}

export function equalMean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

export function rankDecayWeight(rank: number): number {
  const safeRank = Math.max(1, rank);
  return 1 / Math.log2(safeRank + 1);
}

export function rankDecayWeightedMean(
  entries: readonly { rank: number; value: number }[],
): number | null {
  if (entries.length === 0) return null;
  let num = 0;
  let den = 0;
  for (const entry of entries) {
    const w = rankDecayWeight(entry.rank);
    num += entry.value * w;
    den += w;
  }
  return den > 0 ? num / den : null;
}

/**
 * Outlier-resistant Winsorized upper clamp anchored to median + 2*IQR (or min floor),
 * preserving monotonicity w.r.t. every observation while capping viral spikes.
 */
export function winsorizedRankWeightedMean(
  entries: readonly { rank: number; value: number }[],
  minFloor = 100,
): number | null {
  if (entries.length === 0) return null;
  const values = entries.map((entry) => entry.value);
  const med = quantile(values, 0.5) ?? 0;
  const q75 = quantile(values, 0.75) ?? med;
  const q25 = quantile(values, 0.25) ?? med;
  const upperFence = Math.max(
    minFloor,
    q75 + 1.5 * Math.max(0, q75 - q25),
    med * 3 + minFloor,
  );
  return rankDecayWeightedMean(
    entries.map((entry) => ({
      rank: entry.rank,
      value: Math.min(entry.value, upperFence),
    })),
  );
}

function stemArabicOrLatinToken(token: string): string {
  const withoutAl =
    token.startsWith("ال") && token.length > 4 ? token.slice(2) : token;
  if (withoutAl.endsWith("ات") && withoutAl.length >= 5)
    return withoutAl.slice(0, -2);
  if (withoutAl.endsWith("ه") && withoutAl.length >= 4)
    return withoutAl.slice(0, -1);
  return withoutAl;
}

export function tokenizeNormalizedTitleOrQuery(text: string): string[] {
  const norm = normalizeArabicKeyword(text);
  return norm
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .map((tok) => tok.trim())
    .filter((tok) => tok.length > 1 && !ARABIC_STOPWORDS.has(tok));
}

export function scoreTitleQueryAlignment(
  keyword: string,
  title: string | null,
): {
  exactMatch: boolean;
  fullTokenCoverage: boolean;
  tokenOverlapRatio: number;
} {
  const normKw = normalizeArabicKeyword(keyword);
  const normTitle = normalizeArabicKeyword(title ?? "");
  if (!normTitle || !normKw) {
    return {
      exactMatch: false,
      fullTokenCoverage: false,
      tokenOverlapRatio: 0,
    };
  }
  const exactMatch = normTitle.includes(normKw);
  const kwTokens = tokenizeNormalizedTitleOrQuery(keyword);
  if (kwTokens.length === 0) {
    return {
      exactMatch,
      fullTokenCoverage: exactMatch,
      tokenOverlapRatio: exactMatch ? 1 : 0,
    };
  }
  const titleStems = tokenizeNormalizedTitleOrQuery(title ?? "").map(
    stemArabicOrLatinToken,
  );
  const titleStemSet = new Set(titleStems);
  let matched = 0;
  for (const kwTok of kwTokens) {
    const stem = stemArabicOrLatinToken(kwTok);
    if (
      titleStemSet.has(stem) ||
      titleStems.some((ts) => ts.includes(stem) || stem.includes(ts))
    ) {
      matched += 1;
    }
  }
  const tokenOverlapRatio = matched / kwTokens.length;
  return {
    exactMatch,
    fullTokenCoverage: matched === kwTokens.length,
    tokenOverlapRatio,
  };
}
