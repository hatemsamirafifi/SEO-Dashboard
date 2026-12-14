import { hasKeywordMarketMetrics } from "@/shared/keyword-research-sources";
import { z } from "zod";
import type { BillingCustomerContext } from "@/server/billing/subscription";
import { getSeoDataRouter } from "@/server/lib/seo-data";
import {
  getKeywordResearchCreditCap,
  KEYWORD_EXPORT_CREDITS,
} from "@/server/lib/seranking/credits";
import { KeywordResearchBudgetRequiredError } from "@/server/lib/seranking/errors";
import type { KeywordResearchRow, SeedOverviewInfo } from "@/types/keywords";
import { normalizeIntent } from "./helpers";

type Market = {
  projectId: string;
  locationCode: number;
  languageCode: string;
};

type LookupStatus = SeedOverviewInfo["metricsStatus"];
const BATCH_SIZE = 100;

const metricRowsSchema = z.array(
  z.object({
    keyword: z.string(),
    searchVolume: z.number().nullable(),
    keywordDifficulty: z.number().nullable(),
    cpc: z.number().nullable(),
    competition: z.number().nullable(),
    intent: z.string().nullable(),
    providerIntents: z.array(z.string()).optional(),
    monthlySearches: z.array(
      z.object({
        year: z.number().int().positive(),
        month: z.number().int().min(1).max(12),
        searchVolume: z.number().nonnegative(),
      }),
    ),
  }),
);

// Canonical Unicode representation is safe for matching. Arabic letter and
// diacritic folding used by discovery would change the exact export lookup.
function metricKey(keyword: string) {
  return keyword.trim().normalize("NFC").toLowerCase();
}

async function lookupMetrics(
  market: Market,
  billingCustomer: BillingCustomerContext,
  keywords: string[],
  action: "seed-v1" | "enrich-v1",
  credits?: number,
) {
  const response = await getSeoDataRouter().route<
    z.infer<typeof metricRowsSchema>
  >(
    {
      dataType: "keyword_metrics",
      keywords,
      locationCode: market.locationCode,
      languageCode: market.languageCode,
      billingCustomer,
      onlyProvider: "seranking",
      seRankingResearchCredits: credits,
      constraints: {
        projectId: market.projectId,
        keywordResearchAction: action,
      },
    },
    metricRowsSchema,
  );
  const rows = new Map<string, KeywordResearchRow>();
  const byKeyword = new Map(
    response.data.map((row) => [metricKey(row.keyword), row]),
  );
  for (const keyword of keywords) {
    const metric = byKeyword.get(metricKey(keyword));
    if (!metric) continue;
    const intent = normalizeIntent(metric.intent);
    rows.set(keyword, {
      keyword,
      searchVolume: metric.searchVolume,
      keywordDifficulty: metric.keywordDifficulty,
      cpc: metric.cpc,
      competition: metric.competition,
      intent: intent === "unknown" ? null : intent,
      providerIntents: metric.providerIntents,
      trend: metric.monthlySearches,
      attribution: [
        {
          source: "seranking",
          keyword,
          observedAt: response.fetchedAt ?? null,
          cacheStatus: response.fromCache ? "hit" : "miss",
          confidence: "provider_estimate",
        },
      ],
    });
  }
  return { rows, fromCache: response.fromCache };
}

function statusFromError(error: unknown): LookupStatus {
  return error instanceof KeywordResearchBudgetRequiredError
    ? "budget_required"
    : "unavailable";
}

export async function getKeywordResearchSeedMetrics(
  market: Market & { keyword: string },
  billingCustomer: BillingCustomerContext,
): Promise<SeedOverviewInfo> {
  const keyword = market.keyword.trim();
  const overview = { keyword, provider: "seranking" };
  try {
    const { rows, fromCache } = await lookupMetrics(
      market,
      billingCustomer,
      [keyword],
      "seed-v1",
    );
    const row = rows.get(keyword) ?? null;
    return {
      ...overview,
      exactMatchFound: row !== null,
      metricsStatus: row
        ? hasKeywordMarketMetrics(row)
          ? "available"
          : "unavailable"
        : "missing_from_provider",
      row,
      fromCache,
    };
  } catch (error) {
    return {
      ...overview,
      exactMatchFound: false,
      metricsStatus: statusFromError(error),
      row: null,
    };
  }
}

export async function enrichKeywordResearchCandidates(
  market: Market & { keywords: string[] },
  billingCustomer: BillingCustomerContext,
): Promise<{
  rows: KeywordResearchRow[];
  status: LookupStatus;
  fromCache?: boolean;
  checkedKeywords: string[];
}> {
  const candidates = new Map<string, string>();
  for (const input of market.keywords) {
    const keyword = input.trim();
    const key = metricKey(keyword);
    if (key && !candidates.has(key)) candidates.set(key, keyword);
  }
  const keywords = [...candidates.values()].toSorted();
  let credits = await getKeywordResearchCreditCap();
  const rows: KeywordResearchRow[] = [];
  const checkedKeywords: string[] = [];
  let fromCache = true;
  let status: LookupStatus = "missing_from_provider";

  for (let index = 0; index < keywords.length; index += BATCH_SIZE) {
    const batch = keywords.slice(index, index + BATCH_SIZE);
    try {
      const result = await lookupMetrics(
        market,
        billingCustomer,
        batch,
        "enrich-v1",
        credits,
      );
      if (!result.fromCache) credits -= KEYWORD_EXPORT_CREDITS;
      fromCache &&= result.fromCache;
      checkedKeywords.push(...batch);
      rows.push(...[...result.rows.values()].filter(hasKeywordMarketMetrics));
    } catch (error) {
      status = statusFromError(error);
      break;
    }
  }
  return {
    rows,
    status: rows.length ? "available" : status,
    fromCache: checkedKeywords.length > 0 && fromCache,
    checkedKeywords,
  };
}
