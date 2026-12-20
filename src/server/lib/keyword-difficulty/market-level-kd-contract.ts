/**
 * Canonical Market-Level KD Product Contract.
 *
 * Canonical input schema for market-level keyword difficulty requests. Rejects
 * all tenant/personalization fields (`userId`, `projectId`, `targetDomain`,
 * `domainOwnership`, `gscProperty`, `oprScore`, etc.) so the canonical scope is
 * strictly keyword + market/language/device/model evidence — never a user or
 * project scope.
 */
import { z } from "zod";
import { createHash } from "node:crypto";
import { normalizeArabicKeyword } from "@/shared/keyword-relevance";

export const MARKET_LEVEL_KD_CONTRACT_VERSION =
  "market_level_kd_contract_v1" as const;

export const MARKET_LEVEL_KD_ENGINE_C_PIN = {
  status: "inactive_blocked" as const,
  activationAllowed: false as const,
  numericKd: null,
  isValidatedKd: false as const,
};

export const canonicalMarketKdInputSchema = z.strictObject({
  keyword: z.string().trim().min(1).max(240),
  countryCode: z.string().trim().min(2).max(8),
  searchLocation: z.string().trim().min(1).max(160).nullable().optional(),
  languageCode: z.string().trim().min(2).max(16),
  searchEngine: z.enum(["google"]).default("google"),
  device: z.enum(["desktop", "mobile", "unspecified"]).default("unspecified"),
  serpEvidenceTimestamp: z.string().trim().min(1).nullable().optional(),
  modelVersion: z.string().trim().min(1),
});

export type CanonicalMarketKdInput = z.input<
  typeof canonicalMarketKdInputSchema
>;

const CANONICAL_KEYWORD_MAX = 240;

/**
 * Normalize a market-level keyword deterministically.
 *
 * Applies `normalizeArabicKeyword` (Arabic + Latin folding, diacritics/alef
 * variants collapsed, ta marbuta/ya maqsura normalized), then collapses
 * whitespace and lowercases/trims so Arabic and English queries normalize
 * identically across equivalent casing/spacing. The `languageCode` parameter is
 * accepted for future language-specific normalization paths; the deterministic
 * Arabic normalization is applied regardless of language.
 */
export function normalizeMarketKdKeyword(
  keyword: string,
  _languageCode?: string,
): string {
  const normalized = normalizeArabicKeyword(keyword)
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
  return normalized.length > CANONICAL_KEYWORD_MAX
    ? normalized.slice(0, CANONICAL_KEYWORD_MAX).trim()
    : normalized;
}

/**
 * Deterministic canonical cache key for a market-level KD request.
 *
 * `cacheKey` is stable across equivalent keyword casing/spacing/Arabic
 * normalization and is independent of user/project/targetDomain/GSC, while
 * distinct across countryCode, searchLocation (or `none`), languageCode,
 * searchEngine, device, and modelVersion.
 */
export function buildCanonicalMarketKdCacheKey(
  rawInput: z.input<typeof canonicalMarketKdInputSchema>,
): {
  normalizedKeyword: string;
  cacheKey: string;
  scopeHashSha256: string;
  canonicalScope: Record<string, string | null>;
} {
  const input = canonicalMarketKdInputSchema.parse(rawInput);
  const normalizedKeyword = normalizeMarketKdKeyword(
    input.keyword,
    input.languageCode,
  );
  const countryCode = input.countryCode.trim().toUpperCase();
  const languageCode = input.languageCode.trim().toLowerCase();
  const searchLocation = input.searchLocation ?? null;
  const canonicalScope: Record<string, string | null> = {
    keyword: normalizedKeyword,
    countryCode,
    searchLocation,
    languageCode,
    searchEngine: input.searchEngine,
    device: input.device,
    modelVersion: input.modelVersion,
  };
  const scopePayload = JSON.stringify(canonicalScope);
  const scopeHashSha256 = createHash("sha256")
    .update(scopePayload)
    .digest("hex");
  const cacheKey = `${MARKET_LEVEL_KD_CONTRACT_VERSION}:${countryCode}:${languageCode}:${input.searchEngine}:${input.device}:${input.modelVersion}:${searchLocation ?? "none"}:${scopeHashSha256.slice(0, 32)}`;
  return { normalizedKeyword, cacheKey, scopeHashSha256, canonicalScope };
}
