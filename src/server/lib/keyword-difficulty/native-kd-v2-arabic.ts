/**
 * Native KD v2 — conservative Arabic/English normalization, tokenization,
 * transliteration awareness, relevance matching, and intent inference.
 *
 * Deliberately conservative:
 * - Folds only unambiguous Arabic spelling variants (hamza-alef forms, alef
 *   maqsura, ta marbuta, tatweel, and diacritics) and keeps every other letter
 *   distinct (`ء`, `ؤ`, `ئ`, `ذ`, `ض`, `ظ`, `غ` are never rewritten).
 * - Strips only the four definite-article prefixes (`ال`, `وال`, `بال`, `لل`)
 *   and only when at least three letters remain, except for protected tokens.
 * - Never applies multi-letter Arabic suffix stemming. Suffix stripping (e.g.
 *   `-ات`, `-ون`, `-ية`) conflates unrelated words and silently inflates
 *   difficulty, so v2 relies on exact/containment matching instead.
 */
import {
  ALEF_VARIANTS,
  ARABIC_DIACRITICS_OR_TATWEEL,
  ARABIC_MAQSURA,
  BRAND_TOKENS,
  COMMERCIAL_CUES,
  COMMERCIAL_SIGNALS,
  GEO_ALIASES,
  INFORMATIONAL_SIGNALS,
  NEGATIONS,
  NON_WORD,
  STOPWORDS,
  TA_MARBUTA,
  TRANSACTIONAL_CUES,
  TRANSACTIONAL_SIGNALS,
  TRANSLITERATION_CANONICAL,
  type GeoNode,
} from "./native-kd-v2-arabic-lexicon";
import { clamp01, round4 } from "./phase-5b-math";

export type NativeKdRelevanceScore = {
  exactPhraseMatch: boolean;
  tokenCoverage01: number;
  geoMatch01: number;
  negationPreserved: boolean;
  relevance01: number;
};

export type NativeKdIntent =
  | "informational"
  | "commercial"
  | "transactional"
  | "mixed";

/** Unicode NFC, diacritic/tatweel removal, and the four conservative letter folds. */
export function normalizeNativeKdText(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(ARABIC_DIACRITICS_OR_TATWEEL, "")
    .replace(ALEF_VARIANTS, "\u0627")
    .replace(ARABIC_MAQSURA, "\u064A")
    .replace(TA_MARBUTA, "\u0647")
    .replace(NON_WORD, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function stripArticlePrefix(token: string): string {
  for (const prefix of ["وال", "بال", "لل", "ال"]) {
    if (token.startsWith(prefix) && token.length - prefix.length >= 3) {
      return token.slice(prefix.length);
    }
  }
  return token;
}

function resolveGeoNode(token: string): GeoNode | null {
  const direct = GEO_ALIASES[token];
  if (direct) return direct;
  const stripped = stripArticlePrefix(token);
  if (stripped !== token) {
    const strippedMatch = GEO_ALIASES[stripped] ?? GEO_ALIASES[`ال${stripped}`];
    if (strippedMatch) return strippedMatch;
  }
  return GEO_ALIASES[`ال${token}`] ?? null;
}

function canonicalizeToken(raw: string): string {
  const geo = resolveGeoNode(raw);
  if (geo) return geo.id;
  const direct = TRANSLITERATION_CANONICAL[raw];
  if (direct) return direct;
  if (
    NEGATIONS.has(raw) ||
    COMMERCIAL_CUES.has(raw) ||
    TRANSACTIONAL_CUES.has(raw) ||
    BRAND_TOKENS.has(raw)
  )
    return raw;
  const stripped = stripArticlePrefix(raw);
  return TRANSLITERATION_CANONICAL[stripped] ?? stripped;
}

/**
 * Query/document tokenizer preserving negations, geographic modifiers,
 * commercial/transactional cues, brands, and symmetric transliterations.
 * Single characters and ordinary stopwords are dropped; nothing is stemmed.
 */
export function tokenizeNativeKdQuery(text: string): string[] {
  const normalized = normalizeNativeKdText(text);
  if (!normalized) return [];
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const raw of normalized.split(" ")) {
    if (!raw) continue;
    const token = canonicalizeToken(raw);
    if (token.length < 2) continue;
    if (STOPWORDS.has(token) && !NEGATIONS.has(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
  }
  return tokens;
}

function isNumeral(token: string): boolean {
  return /^\d+$/u.test(token);
}

function tokensEquivalent(a: string, b: string): boolean {
  if (a === b) return true;
  if (isNumeral(a) || isNumeral(b)) return false;
  return a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a));
}

function containsTokenSequence(
  haystack: readonly string[],
  needle: readonly string[],
): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    let match = true;
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

function compareGeo(query: GeoNode, target: GeoNode): number {
  if (query.id === target.id) return 1;
  if (
    query.kind === "country" &&
    target.kind === "city" &&
    target.countryId === query.id
  )
    return 1;
  if (
    target.kind === "country" &&
    query.kind === "city" &&
    query.countryId === target.id
  )
    return 1;
  if (query.family !== target.family) return 0;
  return 0.3;
}

function scoreGeoMatch(
  queryText: string,
  targetTokens: readonly string[],
): number {
  const queryGeo = tokenizeNativeKdQuery(queryText)
    .map((token) => GEO_ALIASES[token])
    .filter((node): node is GeoNode => node !== undefined);
  if (queryGeo.length === 0) return 1;
  const targetGeo = targetTokens
    .map((token) => GEO_ALIASES[token])
    .filter((node): node is GeoNode => node !== undefined);
  if (targetGeo.length === 0) return 0.5;
  let total = 0;
  for (const q of queryGeo) {
    let best = 0;
    for (const t of targetGeo) best = Math.max(best, compareGeo(q, t));
    total += best;
  }
  return round4(clamp01(total / queryGeo.length));
}

/**
 * Conservative query/target relevance. Explicit negations are penalized when
 * the target loses the negation, and a required geographic modifier is
 * penalized when the target names a competing city/country instead.
 */
export function scoreNativeKdRelevance(
  query: string,
  targetText: string | null | undefined,
): NativeKdRelevanceScore {
  const queryTokens = tokenizeNativeKdQuery(query);
  const targetTokens = tokenizeNativeKdQuery(targetText ?? "");
  const queryNegations = queryTokens.filter((token) => NEGATIONS.has(token));
  const targetNegations = new Set(
    targetTokens.filter((token) => NEGATIONS.has(token)),
  );
  const contentTokens = queryTokens.filter((token) => !NEGATIONS.has(token));

  const matchedCount = contentTokens.filter((token) =>
    targetTokens.some((candidate) => tokensEquivalent(token, candidate)),
  ).length;
  const tokenCoverage01 =
    contentTokens.length === 0
      ? 0
      : round4(matchedCount / contentTokens.length);
  const geoMatch01 = scoreGeoMatch(query, targetTokens);
  const negationPreserved =
    queryNegations.length === 0
      ? true
      : queryNegations.every((negation) => targetNegations.has(negation));
  const exactPhraseMatch = containsTokenSequence(targetTokens, queryTokens);

  const base = clamp01(
    (exactPhraseMatch ? 0.45 : 0) +
      0.35 * tokenCoverage01 +
      0.12 * geoMatch01 +
      0.08 * (negationPreserved ? 1 : 0),
  );
  const contradictionPenalty =
    (negationPreserved ? 1 : 0.55) * (geoMatch01 === 0 ? 0.6 : 1);

  return {
    exactPhraseMatch,
    tokenCoverage01,
    geoMatch01,
    negationPreserved,
    relevance01: round4(clamp01(base * contradictionPenalty)),
  };
}

function countSignals(haystack: string, signals: readonly string[]): number {
  let count = 0;
  for (const signal of signals) if (haystack.includes(signal)) count += 1;
  return count;
}

/**
 * Intent inference from URL shape + title wording. Returns `null` when neither
 * source carries a recognizable intent cue (unknown stays unknown; never a
 * silent "informational" default).
 */
export function inferNativeKdIntent(
  url: string | null | undefined,
  title: string | null | undefined,
): NativeKdIntent | null {
  const haystack = normalizeNativeKdText(`${url ?? ""} ${title ?? ""}`);
  if (!haystack) return null;
  const candidates: {
    key: "transactional" | "commercial" | "informational";
    score: number;
  }[] = [
    {
      key: "transactional",
      score: countSignals(haystack, TRANSACTIONAL_SIGNALS),
    },
    { key: "commercial", score: countSignals(haystack, COMMERCIAL_SIGNALS) },
    {
      key: "informational",
      score: countSignals(haystack, INFORMATIONAL_SIGNALS),
    },
  ];
  const maxScore = Math.max(...candidates.map((candidate) => candidate.score));
  if (maxScore === 0) return null;
  const winners = candidates.filter(
    (candidate) => candidate.score === maxScore,
  );
  return winners.length === 1 ? (winners[0]?.key ?? null) : "mixed";
}
