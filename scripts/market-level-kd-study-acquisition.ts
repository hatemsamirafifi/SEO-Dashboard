import {
  MARKET_KD_PROVIDER_SHARING_CAPABILITIES,
  resolveMarketKdProviderSharingGate,
} from "../src/server/lib/keyword-difficulty/market-level-cache-policy";
import { extractBaseKeywordCount } from "./market-level-kd-study-draft-helpers";

const RETRY_RATE = 0.05;
const TARGET_URLS_PER_KEYWORD = 10;
const ROBOTS_TXT_ESTIMATED_PER_KEYWORD = 2;
const ROBOTS_TXT_CEILING_PER_KEYWORD = 3;
const STARTER_PACK_MINIMUM_COST_USD = 50;

function providerSharingGate(provider: string) {
  const gate = resolveMarketKdProviderSharingGate({
    providers: [provider],
    credentialSource: "organization",
    requestedScope: "tenant_scoped",
  });
  const capability = MARKET_KD_PROVIDER_SHARING_CAPABILITIES[provider];
  return {
    cacheAllowed: gate.cacheAllowed,
    effectiveScope: gate.effectiveScope,
    maxAllowedScope: gate.maxAllowedScope,
    globalSharingPermitted: gate.globalSharingPermitted,
    globalSharingBlockedReason: gate.globalSharingBlockedReason,
    globalSharedCachingAllowed: false,
    writtenLicensingConfirmationReceived:
      capability?.writtenLicensingConfirmationReceived ?? false,
    crossTenantGlobalSharingAllowed:
      capability?.crossTenantGlobalSharingAllowed ?? false,
    licensingStatus: capability?.licensingStatus ?? "unknown",
  };
}

function serperEstimate(
  base: number,
  temporalSampleSize: number,
  effectiveFollowUpWaves: number,
  totalObservationWaves: number,
) {
  const baseRetryAllowance = Math.ceil(base * RETRY_RATE);
  const basePlusRetry = base + baseRetryAllowance;
  const temporalBasePerWave = temporalSampleSize;
  const temporalBaseRequests = temporalSampleSize * effectiveFollowUpWaves;
  const totalBaseSerpRequests = base + temporalBaseRequests;
  const aggregateRetryAllowance = Math.ceil(totalBaseSerpRequests * RETRY_RATE);
  const temporalRetryPerWave = Math.ceil(temporalSampleSize * RETRY_RATE);
  const temporalRetryAllowance = temporalRetryPerWave * effectiveFollowUpWaves;
  const perWaveRetryAllowance = baseRetryAllowance + temporalRetryAllowance;
  const totalRequests = totalBaseSerpRequests + aggregateRetryAllowance;
  const totalRequestsPerWaveRetry =
    totalBaseSerpRequests + perWaveRetryAllowance;
  const maxRequestCount = Math.max(totalRequests, totalRequestsPerWaveRetry);
  const temporalTotalRequests = temporalBaseRequests + temporalRetryAllowance;
  return {
    followUpWaves: effectiveFollowUpWaves,
    totalObservationWaves,
    baseRequests: base,
    retryAllowance: aggregateRetryAllowance,
    baseRetryAllowance,
    basePlusRetry,
    temporalBasePerWave,
    temporalBaseRequests,
    temporalRetryPerWave,
    temporalRetryAllowance,
    temporalTotalRequests,
    aggregateRetryAllowance,
    perWaveRetryAllowance,
    totalBaseSerpRequests,
    totalRequests,
    totalRequestsPerWaveRetry,
    maxRequestCount,
    expectedCreditsConsumed: totalRequests,
    starterPackMinimumCostUsd: STARTER_PACK_MINIMUM_COST_USD,
  };
}

function publicHtmlEstimate(
  base: number,
  temporalBaseRequests: number,
  effectiveFollowUpWaves: number,
) {
  const maxTargetUrls = base * TARGET_URLS_PER_KEYWORD;
  const estimatedRobotsTxtRequests = base * ROBOTS_TXT_ESTIMATED_PER_KEYWORD;
  const ceilingRobotsTxtRequests = base * ROBOTS_TXT_CEILING_PER_KEYWORD;
  const maxGetRequests = maxTargetUrls + estimatedRobotsTxtRequests;
  const maxCeilingGetRequests = maxTargetUrls + ceilingRobotsTxtRequests;
  return {
    maxTargetUrls,
    estimatedRobotsTxtRequests,
    ceilingRobotsTxtRequests,
    maxGetRequests,
    maxCeilingGetRequests,
    perWave: {
      baselineT0: {
        targetUrls: maxTargetUrls,
        robotsTxtEst: estimatedRobotsTxtRequests,
        robotsTxtCeiling: ceilingRobotsTxtRequests,
        totalEstGets: maxGetRequests,
        maxCeilingGets: maxCeilingGetRequests,
      },
      followUpSerpOnlyMode: {
        waves: effectiveFollowUpWaves,
        targetUrlsPerWave: 0,
        totalGets: 0,
      },
      followUpFullRecrawlSensitivityUpperBound: {
        waves: effectiveFollowUpWaves,
        targetUrlsTotal: temporalBaseRequests * TARGET_URLS_PER_KEYWORD,
        robotsTxtCeilingTotal:
          temporalBaseRequests * ROBOTS_TXT_CEILING_PER_KEYWORD,
        maxCeilingGetsTotal:
          temporalBaseRequests *
          (TARGET_URLS_PER_KEYWORD + ROBOTS_TXT_CEILING_PER_KEYWORD),
      },
    },
  };
}

export function buildAcquisitionEstimates(
  root: Record<string, unknown>,
  temporalSampleSize: number,
  followUpWaves = 2,
) {
  if (!Number.isInteger(followUpWaves) || followUpWaves < 0) {
    throw new Error("followUpWaves must be a non-negative integer");
  }
  const base = extractBaseKeywordCount(root);
  const effectiveFollowUpWaves = temporalSampleSize > 0 ? followUpWaves : 0;
  const totalObservationWaves = 1 + effectiveFollowUpWaves;
  const serper = serperEstimate(
    base,
    temporalSampleSize,
    effectiveFollowUpWaves,
    totalObservationWaves,
  );
  const publicHtml = publicHtmlEstimate(
    base,
    serper.temporalBaseRequests,
    effectiveFollowUpWaves,
  );
  const serperGate = providerSharingGate("serper");
  const publicHtmlGate = providerSharingGate("public_html_structure");
  return {
    dryRunOnly: true as const,
    estimates: {
      baseKeywordCount: base,
      temporalSampleSize,
      followUpWaves: effectiveFollowUpWaves,
      totalObservationWaves,
      serper,
      publicHtml,
      excludedProviders: {
        open_page_rank: 0,
        dataforseo: 0,
        seranking: 0,
        mangools: 0,
      },
      starterPackMinimumCostUsd: STARTER_PACK_MINIMUM_COST_USD,
    },
    followUpWaves: effectiveFollowUpWaves,
    totalObservationWaves,
    serperBaseRequests: base,
    serperBasePlusRetryRequests: serper.basePlusRetry,
    serperTemporalRequests: serper.temporalTotalRequests,
    serperTotalBaseRequests: serper.totalBaseSerpRequests,
    serperTotalRequests: serper.totalRequests,
    serperMaxRequestCount: serper.maxRequestCount,
    expectedCreditsConsumed: serper.expectedCreditsConsumed,
    starterPackMinimumCostUsd: STARTER_PACK_MINIMUM_COST_USD,
    publicHtmlMaxUrlRequests: publicHtml.maxTargetUrls,
    providerSharing: {
      serper: serperGate,
      public_html_structure: publicHtmlGate,
    },
    globalSharedCachingAllowed: false as const,
  };
}
