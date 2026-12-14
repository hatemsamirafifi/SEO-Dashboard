/* eslint-disable eslint/max-lines -- deterministic competition engine with per-URL scope semantics */
import type {
  MangoolsKdCalculationResult,
  MangoolsSerializableRecord,
} from "@/server/lib/mangools/types";
import type { SerpLiveItem } from "@/server/lib/dataforseo";
import {
  assessSerpEvidenceQuality,
  type OrganicSerpObservationInput,
  type SerpEvidenceQualityReport,
} from "./evidence-quality";
import { normalizeUrlEvidenceKey } from "./url-normalizer";

export type CompetitionSerpProvider =
  | "mangools"
  | "serper"
  | "dataforseo"
  | "unknown";

export type NormalizedCompetitionSerpInput = {
  keyword: string;
  provider: CompetitionSerpProvider;
  locationCode: number;
  languageCode: string;
  device: "desktop" | "mobile";
  fetchedAt?: string | null;
  providerMeasuredAt?: string | null;
  isStale?: boolean;
  serpFeatures?: string[];
  searchIntent?: string | string[] | MangoolsSerializableRecord | null;
  contentTypes?: string[] | MangoolsSerializableRecord | null;
  nonOrganicCount?: number;
  items: OrganicSerpObservationInput[];
};

export type AvailableUrlAuthorityEntry = {
  /** First (lowest) organic rank where this deduplicated canonical URL appeared. */
  rank: number;
  canonicalUrl: string;
  /** Trimmed verbatim first-returned URL for this canonical entry. */
  exactReturnedUrl: string;
  domain: string;
  da: number | null;
  pa: number | null;
  cf: number | null;
  tf: number | null;
  lps: number | null;
  refDomains: number | null;
  links: number | null;
  urlKind: "root_url" | "specific_page_url";
  /**
   * Host-root entries carry `domain_or_uncertain_scope` metrics — they are
   * NEVER reported as verified specific-page authority.
   */
  authorityScope: "verified_url_level" | "domain_or_uncertain_scope";
  /** All original organic ranks where this canonical URL appeared (duplicates included). */
  observedRanks: number[];
};

export type TitleRelevanceSummary = {
  totalOrganicChecked: number;
  exactKeywordMatches: number;
  allTokensMatchedCount: number;
  partialTokenMatchedCount: number;
  meanTokenOverlapRatio: number | null;
};

export type SerpCompetitionAssessment = {
  mode: "serp_competition_only";
  /** Numeric KD is never fabricated from titles, domain diversity, or result types. */
  numericKdGenerated: false;
  keyword: string;
  provider: CompetitionSerpProvider;
  scope: {
    locationCode: number;
    languageCode: string;
    device: "desktop" | "mobile";
  };
  freshness: {
    status: "fresh" | "stale" | "unknown";
    fetchedAt: string | null;
    providerMeasuredAt: string | null;
    ageDays: number | null;
  };
  organicResultCount: number;
  uniqueRankingUrlCount: number;
  uniqueDomainCount: number;
  domainConcentrationRatio: number | null;
  repeatedRankingDomains: Array<{
    domain: string;
    occurrences: number;
    ranks: number[];
  }>;
  contentTypes: string[];
  searchIntent: string | string[] | MangoolsSerializableRecord | null;
  titleRelevance: TitleRelevanceSummary;
  serpFeatures: string[];
  availableUrlAuthority: AvailableUrlAuthorityEntry[];
  availableWeakerPageEvidence: AvailableUrlAuthorityEntry[];
  missingLinkEvidence: string[];
  evidenceQuality: SerpEvidenceQualityReport;
  limitations: string[];
};

function tokenizeArabicOrLatin(text: string): string[] {
  return text
    .trim()
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

function summarizeTitleRelevance(
  keyword: string,
  items: OrganicSerpObservationInput[],
): TitleRelevanceSummary {
  const organic = items.filter(
    (item) => !item.resultType || item.resultType.toUpperCase() === "ORGANIC",
  );
  if (organic.length === 0) {
    return {
      totalOrganicChecked: 0,
      exactKeywordMatches: 0,
      allTokensMatchedCount: 0,
      partialTokenMatchedCount: 0,
      meanTokenOverlapRatio: null,
    };
  }
  const normKeyword = keyword.trim().normalize("NFC").toLowerCase();
  const kwTokens = tokenizeArabicOrLatin(keyword);
  let exactKeywordMatches = 0;
  let allTokensMatchedCount = 0;
  let partialTokenMatchedCount = 0;
  let ratioSum = 0;

  for (const item of organic) {
    const title = (item.title ?? "").trim().normalize("NFC").toLowerCase();
    if (normKeyword && title.includes(normKeyword)) {
      exactKeywordMatches += 1;
    }
    if (kwTokens.length > 0) {
      const titleTokens = new Set(tokenizeArabicOrLatin(title));
      const matched = kwTokens.filter((tok) => titleTokens.has(tok)).length;
      const ratio = matched / kwTokens.length;
      ratioSum += ratio;
      if (matched === kwTokens.length) allTokensMatchedCount += 1;
      else if (matched > 0) partialTokenMatchedCount += 1;
    }
  }

  return {
    totalOrganicChecked: organic.length,
    exactKeywordMatches,
    allTokensMatchedCount,
    partialTokenMatchedCount,
    meanTokenOverlapRatio:
      kwTokens.length > 0
        ? Math.round((ratioSum / organic.length) * 1000) / 1000
        : null,
  };
}

/**
 * Normalize a cached Mangools KD/SERP result into a competition-engine input.
 */
export function normalizeMangoolsSerpForCompetition(
  result: MangoolsKdCalculationResult,
  fetchedAt?: string | null,
): NormalizedCompetitionSerpInput {
  const nonOrganicCount = result.nonOrganicItems?.length ?? 0;
  const contentTypes = Array.isArray(result.contentTypes)
    ? result.contentTypes
    : [];

  return {
    keyword: result.keyword,
    provider: "mangools",
    locationCode: result.locationCode,
    languageCode: result.languageCode,
    device: result.platform,
    fetchedAt: fetchedAt ?? result.updatedAt,
    providerMeasuredAt: result.updatedAt,
    isStale: result.stale,
    serpFeatures: result.serpFeatures ?? [],
    searchIntent: result.searchIntent ?? null,
    contentTypes,
    nonOrganicCount,
    items: result.competitorMetrics.map((m) => ({
      rank: m.rank,
      resultType: m.resultType ?? "organic",
      url: m.url,
      domain: m.domain,
      title: m.title,
      description: m.description,
      da: m.da,
      pa: m.pa,
      cf: m.cf,
      tf: m.tf,
      lps: m.lps,
      ev: m.ev,
      links: m.links,
      refDomains: m.refDomains ?? null,
      // Phase 4A: per-item Moz/Majestic/rank/fb timestamps are forwarded so
      // evidence quality evaluates each metric source's freshness
      // independently of the SERP snapshot dates.
      metricTimestamps: m.metricTimestamps ?? null,
    })),
  };
}

/**
 * Normalize raw Serper or historical DataForSEO SERP items (e.g. from R2 `seo:serp:*`)
 * cleanly without calling external providers or fabricating link authority metrics.
 */
export function normalizeRawSerpItemsForCompetition(input: {
  keyword: string;
  items: SerpLiveItem[];
  locationCode: number;
  languageCode: string;
  device?: "desktop" | "mobile";
  fetchedAt?: string | null;
  providerHint?: CompetitionSerpProvider;
}): NormalizedCompetitionSerpInput {
  const firstMeta = input.items[0] as Record<string, unknown> | undefined;
  const rawProvider =
    typeof firstMeta?._provider === "string"
      ? firstMeta._provider.toLowerCase()
      : null;
  const provider: CompetitionSerpProvider =
    rawProvider === "serper"
      ? "serper"
      : rawProvider === "dataforseo"
        ? "dataforseo"
        : (input.providerHint ?? "unknown");
  const fetchedAt =
    input.fetchedAt ??
    (typeof firstMeta?._fetchedAt === "string" ? firstMeta._fetchedAt : null);

  const featureTypes = new Set<string>();
  const organic: OrganicSerpObservationInput[] = [];
  let nonOrganicCount = 0;

  for (const item of input.items) {
    if (!item || typeof item !== "object") continue;
    if (item.type && item.type !== "organic") {
      featureTypes.add(item.type);
      nonOrganicCount += 1;
      continue;
    }
    organic.push({
      rank: item.rank_group ?? item.rank_absolute ?? organic.length + 1,
      resultType: item.type ?? "organic",
      url: item.url ?? "",
      domain: item.domain ?? "",
      title: item.title ?? "",
      description: item.description ?? "",
      da: null,
      pa: null,
      cf: null,
      tf: null,
      lps: null,
      ev: item.etv ?? null,
      links: item.backlinks_info?.backlinks ?? null,
      refDomains: item.backlinks_info?.referring_domains ?? null,
    });
  }

  return {
    keyword: input.keyword,
    provider,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    device: input.device ?? "desktop",
    fetchedAt,
    providerMeasuredAt: fetchedAt,
    serpFeatures: [...featureTypes],
    nonOrganicCount,
    items: organic,
  };
}

type UrlAuthorityAccumulator = {
  canonicalUrl: string;
  exactReturnedUrl: string;
  domain: string;
  da: number | null;
  pa: number | null;
  cf: number | null;
  tf: number | null;
  lps: number | null;
  refDomains: number | null;
  links: number | null;
  hasAuthorityMetrics: boolean;
  urlKind: "root_url" | "specific_page_url";
  observedRanks: number[];
};

/**
 * Deduplicate URL authority evidence conservatively by canonical URL.
 * Duplicate occurrences merge their observed ranks and (only for entries
 * lacking metrics) their metric values; stored metric VALUES from earlier
 * occurrences never overwrite. Host-root entries are marked
 * `domain_or_uncertain_scope` and are never reported as specific-page
 * authority.
 */
function collectUrlAuthorityEvidence(items: OrganicSerpObservationInput[]): {
  domainRanks: Map<string, number[]>;
  availableUrlAuthority: AvailableUrlAuthorityEntry[];
} {
  const domainRanks = new Map<string, number[]>();
  const urlAuthorityAccumulators = new Map<string, UrlAuthorityAccumulator>();

  for (const item of items) {
    if (item.resultType && item.resultType.toUpperCase() !== "ORGANIC") {
      continue;
    }
    const norm = normalizeUrlEvidenceKey(item.url);
    const domain = norm.rootDomain || item.domain?.trim().toLowerCase() || "";
    if (domain) {
      const existing = domainRanks.get(domain) ?? [];
      existing.push(item.rank);
      domainRanks.set(domain, existing);
    }

    if (!norm.valid || !norm.canonicalUrl) continue;

    const urlKind =
      norm.isRootUrl && !norm.search ? "root_url" : "specific_page_url";
    let accumulator = urlAuthorityAccumulators.get(norm.canonicalUrl);
    if (!accumulator) {
      accumulator = {
        canonicalUrl: norm.canonicalUrl,
        exactReturnedUrl: norm.exactReturnedUrl ?? norm.canonicalUrl,
        domain: norm.hostname ?? domain,
        da: item.da ?? null,
        pa: item.pa ?? null,
        cf: item.cf ?? null,
        tf: item.tf ?? null,
        lps: item.lps ?? null,
        refDomains: item.refDomains ?? null,
        links: item.links ?? null,
        hasAuthorityMetrics:
          item.da !== null ||
          item.pa !== null ||
          item.lps !== null ||
          item.refDomains !== null,
        urlKind,
        observedRanks: [item.rank],
      };
      urlAuthorityAccumulators.set(norm.canonicalUrl, accumulator);
    } else {
      // Duplicate occurrence: observed ranks and authority metric presence
      // merge conservatively; stored metric VALUES never overwrite.
      accumulator.observedRanks.push(item.rank);
      if (!accumulator.hasAuthorityMetrics) {
        accumulator.da = item.da ?? accumulator.da;
        accumulator.pa = item.pa ?? accumulator.pa;
        accumulator.cf = item.cf ?? accumulator.cf;
        accumulator.tf = item.tf ?? accumulator.tf;
        accumulator.lps = item.lps ?? accumulator.lps;
        accumulator.refDomains = item.refDomains ?? accumulator.refDomains;
        accumulator.links = item.links ?? accumulator.links;
        accumulator.hasAuthorityMetrics =
          item.da !== null ||
          item.pa !== null ||
          item.lps !== null ||
          item.refDomains !== null;
      }
    }
  }

  const availableUrlAuthority: AvailableUrlAuthorityEntry[] = Array.from(
    urlAuthorityAccumulators.values(),
  )
    .filter((acc) => acc.hasAuthorityMetrics)
    .map((acc) => ({
      rank: Math.min(...acc.observedRanks),
      canonicalUrl: acc.canonicalUrl,
      exactReturnedUrl: acc.exactReturnedUrl,
      domain: acc.domain,
      da: acc.da,
      pa: acc.pa,
      cf: acc.cf,
      tf: acc.tf,
      lps: acc.lps,
      refDomains: acc.refDomains,
      links: acc.links,
      urlKind: acc.urlKind,
      authorityScope:
        acc.urlKind === "root_url"
          ? ("domain_or_uncertain_scope" as const)
          : ("verified_url_level" as const),
      observedRanks: [...acc.observedRanks].toSorted((a, b) => a - b),
    }))
    .toSorted(
      (a, b) => a.rank - b.rank || a.canonicalUrl.localeCompare(b.canonicalUrl),
    );

  return { domainRanks, availableUrlAuthority };
}

/**
 * Deterministic Cache-Only SERP Competition Engine (Section 12).
 * Never calls external providers and never produces an unvalidated 0-100 KD number.
 */
export function analyzeCachedSerpCompetition(
  input: NormalizedCompetitionSerpInput,
  options?: {
    expectedScope?: {
      locationCode: number;
      languageCode: string;
      device: "desktop" | "mobile";
    };
    now?: Date;
  },
): SerpCompetitionAssessment {
  const scopeCompatible = options?.expectedScope
    ? options.expectedScope.locationCode === input.locationCode &&
      options.expectedScope.languageCode.trim().toLowerCase() ===
        input.languageCode.trim().toLowerCase() &&
      options.expectedScope.device === input.device
    : true;

  const quality = assessSerpEvidenceQuality({
    items: input.items,
    nonOrganicCount: input.nonOrganicCount,
    providerMeasuredAt: input.providerMeasuredAt,
    fetchedAt: input.fetchedAt,
    isStale: input.isStale,
    scopeCompatible,
    now: options?.now,
  });

  const { domainRanks, availableUrlAuthority } = collectUrlAuthorityEvidence(
    input.items,
  );

  const repeatedRankingDomains = [...domainRanks.entries()]
    .filter(([, ranks]) => ranks.length > 1)
    .map(([domain, ranks]) => ({
      domain,
      occurrences: ranks.length,
      ranks: ranks.toSorted((a, b) => a - b),
    }))
    .toSorted((a, b) => b.occurrences - a.occurrences);

  // Identify weaker-page evidence strictly via observed numeric authority/LPS
  // metrics on VERIFIED specific-page entries — never merely because a URL
  // belongs to social media, directories, or forums, and never from host-root
  // URLs whose authority is domain-level or uncertain in scope.
  const availableWeakerPageEvidence = availableUrlAuthority.filter((entry) => {
    if (entry.authorityScope !== "verified_url_level") return false;
    if (entry.lps !== null && entry.lps !== undefined) {
      return entry.lps <= 20;
    }
    if (entry.pa !== null && entry.da !== null) {
      return entry.pa <= 25 && entry.da <= 25;
    }
    return false;
  });

  const missingLinkEvidence: string[] = [];
  if (availableUrlAuthority.length === 0) {
    missingLinkEvidence.push(
      `SERP from "${input.provider}" contains no URL-level authority or backlink metrics`,
    );
  } else {
    if (quality.refDomainsCoverageCount === 0) {
      missingLinkEvidence.push(
        "URL-level Referring Domains (RefDomains) not present",
      );
    }
    if (quality.lpsCoverageCount < quality.uniqueOrganicUrlCount) {
      missingLinkEvidence.push(
        `URL LPS present for ${quality.lpsCoverageCount}/${quality.uniqueOrganicUrlCount} unique organic URLs`,
      );
    }
    if ((quality.rootUrlCount ?? 0) > 0) {
      missingLinkEvidence.push(
        `${quality.rootUrlCount} ranking URL(s) are host-root URLs: their authority scope is domain-level or uncertain, not verified specific-page authority`,
      );
    }
    if (quality.invalidOrMissingUrlCount > 0) {
      missingLinkEvidence.push(
        `${quality.invalidOrMissingUrlCount} organic result(s) have missing or invalid URLs`,
      );
    }
  }

  const domainConcentrationRatio =
    quality.organicResultCount > 0
      ? Math.round(
          (quality.uniqueDomainCount / quality.organicResultCount) * 1000,
        ) / 1000
      : null;

  const contentTypes = Array.isArray(input.contentTypes)
    ? input.contentTypes
    : [];

  const limitations: string[] = [
    "Competition assessment does not estimate a 0-100 Keyword Difficulty score.",
    "Observed low authority metrics do not by themselves prove a page is easy to outrank.",
  ];
  if (quality.coverageCategory !== "high") {
    limitations.push(...quality.missingMetricReasons);
  }

  return {
    mode: "serp_competition_only",
    numericKdGenerated: false,
    keyword: input.keyword,
    provider: input.provider,
    scope: {
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      device: input.device,
    },
    freshness: {
      status: quality.metricFreshness,
      fetchedAt: input.fetchedAt ?? null,
      providerMeasuredAt: input.providerMeasuredAt ?? null,
      ageDays: quality.providerMeasurementAgeDays,
    },
    organicResultCount: quality.organicResultCount,
    uniqueRankingUrlCount: quality.uniqueOrganicUrlCount,
    uniqueDomainCount: quality.uniqueDomainCount,
    domainConcentrationRatio,
    repeatedRankingDomains,
    contentTypes,
    searchIntent: input.searchIntent ?? null,
    titleRelevance: summarizeTitleRelevance(input.keyword, input.items),
    serpFeatures: input.serpFeatures ?? [],
    availableUrlAuthority,
    availableWeakerPageEvidence,
    missingLinkEvidence,
    evidenceQuality: quality,
    limitations,
  };
}
