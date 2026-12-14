import { normalizeUrlEvidenceKey } from "./url-normalizer";

export type CachedSerpCreditObservation = {
  keyword: string;
  provider: "mangools" | "serper" | "dataforseo" | "unknown";
  hasDirectProviderKd: boolean;
  items: Array<{
    url?: string | null;
    domain?: string | null;
    hasUrlAuthority: boolean;
  }>;
};

export type CreditEfficiencyReport = {
  totalSerpsInspected: number;
  unscoredSerpsCount: number;
  totalOrganicEntries: number;
  uniqueCanonicalUrls: number;
  urlsWithAuthorityCount: number;
  sharedUrlsAcrossMultipleSerps: string[];
  sharedUrlsReusableForUnscoredCount: number;
  unscoredEntriesCoveredByCachedAuthority: number;
  theoreticalMaxUrlCoverageRate: number;
  honestAssessment: string;
};

/**
 * Empirically measure shared URL evidence reuse and credit-saving potential (Section 16).
 * Reports actual measured reuse without claiming unverified credit savings.
 */
export function evaluateSharedUrlCreditEfficiency(
  serps: CachedSerpCreditObservation[],
): CreditEfficiencyReport {
  const urlSerpCount = new Map<string, number>();
  const urlWithAuthority = new Set<string>();
  let totalOrganicEntries = 0;
  let unscoredTotalUrls = 0;
  let unscoredCoveredUrls = 0;
  let unscoredSerpsCount = 0;

  for (const serp of serps) {
    if (!serp.hasDirectProviderKd) unscoredSerpsCount += 1;
    const seenInSerp = new Set<string>();
    for (const item of serp.items) {
      totalOrganicEntries += 1;
      const norm = normalizeUrlEvidenceKey(item.url);
      if (!norm.valid || !norm.canonicalUrl) continue;
      if (!seenInSerp.has(norm.canonicalUrl)) {
        seenInSerp.add(norm.canonicalUrl);
        urlSerpCount.set(
          norm.canonicalUrl,
          (urlSerpCount.get(norm.canonicalUrl) ?? 0) + 1,
        );
      }
      if (item.hasUrlAuthority) {
        urlWithAuthority.add(norm.canonicalUrl);
      }
    }
  }

  const sharedUrlsAcrossMultipleSerps = [...urlSerpCount.entries()]
    .filter(([, count]) => count > 1)
    .map(([u]) => u);

  const reusableOnUnscored = new Set<string>();
  for (const serp of serps) {
    if (serp.hasDirectProviderKd) continue;
    for (const item of serp.items) {
      const norm = normalizeUrlEvidenceKey(item.url);
      if (!norm.valid || !norm.canonicalUrl) continue;
      unscoredTotalUrls += 1;
      if (urlWithAuthority.has(norm.canonicalUrl)) {
        reusableOnUnscored.add(norm.canonicalUrl);
        unscoredCoveredUrls += 1;
      }
    }
  }

  const theoreticalMaxUrlCoverageRate =
    unscoredTotalUrls > 0
      ? Math.round((unscoredCoveredUrls / unscoredTotalUrls) * 1000) / 1000
      : 0;

  const honestAssessment =
    urlWithAuthority.size === 0 || unscoredCoveredUrls === 0
      ? "No measurable direct lookup savings yet: existing cached SERPs have minimal shared URL-level authority overlap."
      : `${reusableOnUnscored.size} URL authority observation(s) overlap onto unscored SERPs (${unscoredCoveredUrls}/${unscoredTotalUrls} unscored slots); local Mode C competition still saves 100% of repeat SERP lookups.`;

  return {
    totalSerpsInspected: serps.length,
    unscoredSerpsCount,
    totalOrganicEntries,
    uniqueCanonicalUrls: urlSerpCount.size,
    urlsWithAuthorityCount: urlWithAuthority.size,
    sharedUrlsAcrossMultipleSerps,
    sharedUrlsReusableForUnscoredCount: reusableOnUnscored.size,
    unscoredEntriesCoveredByCachedAuthority: unscoredCoveredUrls,
    theoreticalMaxUrlCoverageRate,
    honestAssessment,
  };
}
