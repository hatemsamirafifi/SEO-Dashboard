import type { CachedCompetitionResult } from "@/server/features/keywords/services/research/cached-competition";
import type { CachedKdHydrationResult } from "@/server/features/keywords/services/research/cached-kd-hydration";
import type { OnDemandKdStatusCheckResult } from "@/server/features/keywords/services/research/on-demand-kd";
import type { ResearchResult } from "@/server/features/keywords/services/research/research";
import type {
  MangoolsKdCalculationResult,
  MangoolsPlatform,
} from "@/server/lib/mangools/types";
import type { KeywordResearchRow } from "@/types/keywords";

export const KD_PHASE2B_FIXTURE_KEYWORD = "عشب صناعي للملاعب";

const TREND_SAMPLE = [
  { year: 2026, month: 8, searchVolume: 900 },
  { year: 2026, month: 9, searchVolume: 1100 },
  { year: 2026, month: 10, searchVolume: 1200 },
];

export function buildKdPhase2bMangoolsResult(
  locationCode = 2818,
  languageCode = "ar",
  platform: MangoolsPlatform = "desktop",
): MangoolsKdCalculationResult {
  return {
    keyword: KD_PHASE2B_FIXTURE_KEYWORD,
    keywordDifficulty: 18,
    difficultyLabel: "Still Easy",
    source: "mangools",
    status: "available",
    rankUpdatedAt: 1790812800,
    updatedAt: "2026-10-01T00:00:00.000Z",
    serpCreatedAt: "2026-10-01T00:00:00.000Z",
    totalResults: 185_000,
    serpFeatures: ["people_also_ask", "local_pack"],
    searchIntent: "commercial",
    platform,
    locationCode,
    languageCode,
    fromCache: true,
    stale: true,
    confidence: "provider_estimate",
    competitorMetrics: [
      {
        rank: 1,
        url: "https://grassegypt.com/",
        domain: "grassegypt.com",
        title: "عشب صناعي للملاعب في مصر",
        description: "شركة تركيب نجيل صناعي للملاعب الرياضية",
        da: 31,
        pa: 24,
        cf: 20,
        tf: 15,
        lps: 27,
        ev: 140,
        links: 18,
        refDomains: 0,
        refIps: 0,
        fbShares: 2,
      },
      {
        rank: 2,
        url: "https://turf-courts.example.eg/guide",
        domain: "turf-courts.example.eg",
        title: "مواصفات عشب صناعي للملاعب",
        description: "دليل مواصفات النجيل الصناعي",
        da: 25,
        pa: 19,
        cf: 16,
        tf: 12,
        lps: 21,
        ev: 90,
        links: 9,
        refDomains: null,
        refIps: null,
        fbShares: 0,
      },
    ],
  };
}

export function getKdPhase2bResearchFixture(): ResearchResult {
  const rows: KeywordResearchRow[] = [
    {
      keyword: KD_PHASE2B_FIXTURE_KEYWORD,
      searchVolume: 1200,
      trend: TREND_SAMPLE,
      cpc: 0.65,
      competition: 0.45,
      intent: "commercial",
      keywordDifficulty: 18,
      selectedDifficultySource: "mangools",
      mangoolsDifficulty: {
        difficulty: 18,
        updatedAt: "2026-10-01T00:00:00.000Z",
        rankUpdatedAt: 1790812800,
        platform: "desktop",
        status: "available",
        stale: true,
        evidenceCoverage: "partial",
        missingEvidenceReasons: ["Referring Domains missing for 1/2 URLs"],
      },
    },
    {
      keyword: "تركيب عشب صناعي",
      searchVolume: 880,
      trend: TREND_SAMPLE,
      cpc: 0.55,
      competition: 0.4,
      intent: "commercial",
      keywordDifficulty: 29,
      metricSources: {
        searchVolume: "seranking",
        cpc: "seranking",
        keywordDifficulty: "dataforseo_historical",
      },
    },
    {
      keyword: "اسعار النجيل الصناعي",
      searchVolume: 740,
      trend: TREND_SAMPLE,
      cpc: 0.42,
      competition: 0.35,
      intent: "commercial",
      keywordDifficulty: 35,
      selectedDifficultySource: "seranking",
    },
    {
      keyword: "صيانة ملاعب كرة قدم",
      searchVolume: 510,
      trend: TREND_SAMPLE,
      cpc: 0.38,
      competition: 0.3,
      intent: "informational",
      keywordDifficulty: 42,
    },
    {
      keyword: "عشب صناعي سهل",
      searchVolume: 190,
      trend: TREND_SAMPLE,
      cpc: 0.15,
      competition: 0.12,
      intent: "informational",
      keywordDifficulty: 0,
      selectedDifficultySource: "mangools",
      mangoolsDifficulty: {
        difficulty: 0,
        updatedAt: "2026-11-28T00:00:00.000Z",
        rankUpdatedAt: 1795824000,
        platform: "desktop",
        status: "available",
        stale: false,
        evidenceCoverage: "high",
      },
    },
    {
      keyword: "توريد نجيل صناعي",
      searchVolume: 320,
      trend: TREND_SAMPLE,
      cpc: 0.5,
      competition: 0.38,
      intent: "commercial",
      keywordDifficulty: null,
    },
  ];

  return {
    provider: "seranking",
    rows,
    source: "related",
    usedFallback: false,
    diagnostics: {
      requestedMode: "auto",
      threshold: 3,
      sourceAttempts: [
        {
          source: "related",
          rowCount: rows.length,
          nonSeedCount: rows.length - 1,
        },
      ],
    },
  };
}

export function getCachedMangoolsKdHydrationFixture(input: {
  keywords: string[];
  locationCode: number;
  languageCode: string;
  platform: MangoolsPlatform;
}): CachedKdHydrationResult {
  const cachedSnap = buildKdPhase2bMangoolsResult(
    input.locationCode,
    input.languageCode,
    input.platform,
  );
  return {
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    platform: input.platform,
    entries: input.keywords.map((kw) => {
      const normalized = kw.trim().normalize("NFC").toLowerCase();
      if (normalized === KD_PHASE2B_FIXTURE_KEYWORD) {
        return {
          keyword: kw,
          languageCode: input.languageCode,
          platform: input.platform,
          cachedResult: cachedSnap,
          stale: true,
        };
      }
      return {
        keyword: kw,
        languageCode: input.languageCode,
        platform: input.platform,
        cachedResult: null,
        stale: false,
      };
    }),
  };
}

export function getCheckOnDemandKdFixture(input: {
  keyword: string;
  locationCode: number;
  languageCode: string;
  platform: MangoolsPlatform;
}): OnDemandKdStatusCheckResult {
  if (input.keyword.trim() === KD_PHASE2B_FIXTURE_KEYWORD) {
    return {
      keyword: input.keyword,
      isCached: true,
      stale: true,
      cachedResult: buildKdPhase2bMangoolsResult(
        input.locationCode,
        input.languageCode,
        input.platform,
      ),
      cost: 1,
      poolName: "serps",
      chargeSource: "welcome",
      configured: true,
      enabled: true,
      canCalculate: true,
      remainingLookups: 98,
      welcomeRemaining: 98,
      dailyPoolRemaining: 5,
      confirmationToken: "e2e-fixture-confirmation-token",
      reason: "READY",
    };
  }
  return {
    keyword: input.keyword,
    isCached: false,
    cost: 1,
    poolName: "serps",
    chargeSource: "welcome",
    configured: true,
    enabled: true,
    canCalculate: true,
    remainingLookups: 98,
    welcomeRemaining: 98,
    dailyPoolRemaining: 5,
    confirmationToken: "e2e-fixture-confirmation-token",
    reason: "READY",
  };
}

export function getAnalyzeCachedCompetitionFixture(input: {
  keyword: string;
  locationCode: number;
  languageCode: string;
  platform: MangoolsPlatform;
}): CachedCompetitionResult {
  return {
    found: true,
    creditsConsumed: 0,
    calibrationStatus: "calibration_blocked",
    message:
      "Cache-only SERP competition analyzed from serper cache (0 external calls; link-level KD unavailable without link metrics).",
    resolution: {
      keywordDifficulty: null,
      kdSource: null,
      kdSourceLabel: "Unknown Source",
      kdMode: "serp_competition_only",
      providerMeasuredAt: "2026-11-26T00:00:00.000Z",
      fetchedAt: "2026-11-26T00:00:00.000Z",
      freshness: "fresh",
      market: input.locationCode,
      language: input.languageCode,
      device: input.platform,
      evidenceCoverage: "partial",
      evidenceReference: null,
      missingEvidenceReasons: [
        "Referring Domains (RefDomains) unavailable for all URLs",
      ],
      competitionAssessment: {
        mode: "serp_competition_only",
        numericKdGenerated: false,
        keyword: input.keyword,
        provider: "serper",
        scope: {
          locationCode: input.locationCode,
          languageCode: input.languageCode,
          device: input.platform,
        },
        freshness: {
          status: "fresh",
          fetchedAt: "2026-11-26T00:00:00.000Z",
          providerMeasuredAt: "2026-11-26T00:00:00.000Z",
          ageDays: 4,
        },
        organicResultCount: 3,
        uniqueRankingUrlCount: 2,
        uniqueDomainCount: 2,
        domainConcentrationRatio: 0.67,
        repeatedRankingDomains: [
          { domain: "grassegypt.com", occurrences: 2, ranks: [1, 2] },
        ],
        contentTypes: [],
        searchIntent: "commercial",
        titleRelevance: {
          totalOrganicChecked: 3,
          exactKeywordMatches: 1,
          allTokensMatchedCount: 2,
          partialTokenMatchedCount: 1,
          meanTokenOverlapRatio: 0.83,
        },
        serpFeatures: ["people_also_ask", "local_pack"],
        availableUrlAuthority: [],
        availableWeakerPageEvidence: [],
        missingLinkEvidence: [
          "Referring Domains (RefDomains) unavailable for all URLs",
        ],
        evidenceQuality: {
          organicResultCount: 3,
          nonOrganicFilteredCount: 1,
          validUrlCount: 3,
          invalidOrMissingUrlCount: 0,
          uniqueOrganicUrlCount: 2,
          duplicateUrlCount: 1,
          uniqueDomainCount: 2,
          urlAuthorityCoverageCount: 0,
          lpsCoverageCount: 0,
          refDomainsCoverageCount: 0,
          metricFreshness: "fresh",
          providerMeasurementAgeDays: 4,
          scopeCompatible: true,
          missingMetricReasons: [
            "Referring Domains (RefDomains) unavailable for all URLs",
          ],
          coverageCategory: "partial",
        },
        limitations: [
          "Calibration blocked: OpenSEO never fabricates synthetic numeric KD.",
        ],
      },
    },
  };
}
