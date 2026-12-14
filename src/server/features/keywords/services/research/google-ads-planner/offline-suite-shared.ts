import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PlatformProxy } from "wrangler";
import { vi } from "vitest";
import {
  DEFAULT_KEYWORD_PLANNER_CONFIG,
  type GoogleAdsKeywordPlannerConfig,
} from "@/server/lib/google-ads-keyword-planner/config";
import {
  KeywordPlannerClient,
  type KeywordPlannerFetch,
} from "@/server/lib/google-ads-keyword-planner/client";
import type { MangoolsClient } from "@/server/lib/mangools/client";
import { normalizeHistoricalMetricsResponse } from "@/server/lib/google-ads-keyword-planner/historical-metrics";
import { saveKeywordPlannerObservations } from "@/server/lib/google-ads-keyword-planner/cache";
import {
  computeKeywordPlannerAccountHash,
  type KeywordPlannerNetwork,
  type KeywordPlannerYearMonthRange,
} from "@/server/lib/google-ads-keyword-planner/types";
import type { SelectiveEnrichmentDeps } from "../selective-enrichment-types";

/** Pure fixture helpers for the Brief 2 offline verification suite. No
 *  vi.mock here: mock wiring lives in each test file (hoisting). */

/** Start an isolated real Miniflare R2 (CAS semantics, no mocks). The
 *  returned `env` must be attached to the test file's hoisted env holder. */
export async function startOfflineMiniflareR2(): Promise<{
  env: unknown;
  dispose: () => Promise<void>;
}> {
  const persistDir = mkdtempSync(join(tmpdir(), "openseo-planner-brief2-"));
  const { getPlatformProxy } = await import("wrangler");
  const proxy: PlatformProxy = await getPlatformProxy({
    persist: { path: persistDir },
    remoteBindings: false,
  });
  return {
    env: proxy.env,
    dispose: async () => {
      await proxy.dispose();
      rmSync(persistDir, { recursive: true, force: true });
    },
  };
}

export type StoredSettingsRow = { credentialsCiphertext: string | null };
export type SettingsDb = Map<string, StoredSettingsRow>;

const SETTINGS_PREFIX = "cipher:google_ads_keyword_planner:";

/** Serializes a merged config the same way the crypto mock decrypts it. */
export function serializeKeywordPlannerConfig(json: unknown): string {
  return `${SETTINGS_PREFIX}${JSON.stringify(json)}`;
}

export function keywordPlannerConfig(
  patch: Partial<GoogleAdsKeywordPlannerConfig>,
): GoogleAdsKeywordPlannerConfig {
  return { ...DEFAULT_KEYWORD_PLANNER_CONFIG, ...patch };
}

export async function storeKeywordPlannerConfig(
  settingsDb: SettingsDb,
  organizationId: string,
  patch: Partial<GoogleAdsKeywordPlannerConfig>,
): Promise<void> {
  settingsDb.set(`google_ads_keyword_planner:${organizationId}`, {
    credentialsCiphertext: serializeKeywordPlannerConfig(
      keywordPlannerConfig(patch),
    ),
  });
}

export async function computeSharedAccountHash(
  patch: Pick<
    GoogleAdsKeywordPlannerConfig,
    "customerId" | "loginCustomerId" | "grantAccountId"
  >,
): Promise<string> {
  return computeKeywordPlannerAccountHash({
    customerId: patch.customerId ?? "0000000000",
    loginCustomerId: patch.loginCustomerId ?? null,
    grantAccountId: patch.grantAccountId ?? null,
  });
}

export type CapturedPlannerFetch = {
  fetchFn: KeywordPlannerFetch;
  /** Absolute URLs of every captured wire call, in order. */
  urls: string[];
  /** Serialized request bodies of every captured wire call, in order. */
  bodies: string[];
  /** Request headers of every captured wire call, in order. */
  headersList: Headers[];
};

export type FetchResponder =
  | { status: number; body: unknown }
  | { error: Error };

/** Strict single-shot response queue capturing every wire call (a drained
 *  queue throws so extra calls surface loudly: no accidental live traffic). */
export function makeFetchFunction(
  responses: FetchResponder[],
): CapturedPlannerFetch {
  const queue = [...responses];
  const urls: string[] = [];
  const bodies: string[] = [];
  const headersList: Headers[] = [];
  const fetchFn = vi.fn(
    async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const next = queue.shift();
      if (!next)
        throw new Error(
          "Unexpected live planner fetch call (queue exhausted).",
        );
      if ("error" in next) throw next.error;
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      urls.push(urlStr);
      bodies.push(typeof init?.body === "string" ? init.body : "");
      headersList.push(new Headers(init?.headers));
      return new Response(JSON.stringify(next.body), {
        status: next.status,
        headers: { "content-type": "application/json" },
      });
    },
  );
  return { fetchFn, urls, bodies, headersList };
}

export const OFFLINE_DATE_RANGE: KeywordPlannerYearMonthRange = {
  start: { year: 2025, month: 11 },
  end: { year: 2026, month: 10 },
};

/** Builds the v26 response fixture for one canonical keyword row. */
export function historicalMetricsRow(input: {
  text: string;
  closeVariants?: string[];
  avgMonthlySearches?: string | null;
  averageCpcMicros?: string | null;
  lowTopOfPageBidMicros?: string | null;
  highTopOfPageBidMicros?: string | null;
  competition?: string;
  competitionIndex?: string | null;
  monthlySearchVolumes?: Array<{
    year: string;
    month: string;
    monthlySearches?: string;
  }>;
}): Record<string, unknown> {
  const row: Record<string, unknown> = { text: input.text };
  if (input.closeVariants) row.closeVariants = input.closeVariants;
  row.keywordMetrics = {
    avgMonthlySearches: input.avgMonthlySearches ?? "12300",
    averageCpcMicros: input.averageCpcMicros ?? "1500000",
    lowTopOfPageBidMicros: input.lowTopOfPageBidMicros ?? "900000",
    highTopOfPageBidMicros: input.highTopOfPageBidMicros ?? "2100000",
    competition: input.competition ?? "MEDIUM",
    competitionIndex: input.competitionIndex ?? "47",
    ...(input.monthlySearchVolumes
      ? { monthlySearchVolumes: input.monthlySearchVolumes }
      : {}),
  };
  return row;
}

export async function seedPlannerCache(input: {
  organizationId: string;
  accountHash: string;
  keywords: string[];
  network?: KeywordPlannerNetwork;
  currencyCode: string;
  dateRange?: KeywordPlannerYearMonthRange;
  rows: Record<string, unknown>[];
  now?: Date;
}): Promise<void> {
  const result = await normalizeHistoricalMetricsResponse(
    { results: input.rows },
    {
      submittedKeywords: input.keywords,
      accountHash: input.accountHash,
      network: input.network ?? "GOOGLE_SEARCH",
      locationCode: 2818,
      languageCode: "ar",
      dateRange: input.dateRange ?? OFFLINE_DATE_RANGE,
      currencyCode: input.currencyCode,
      marketCurrencyCode: "EGP",
      providerTimestamp: input.now?.toISOString() ?? new Date().toISOString(),
      fetchedAt: input.now?.toISOString() ?? new Date().toISOString(),
    },
  );
  await saveKeywordPlannerObservations({
    organizationId: input.organizationId,
    accountHash: input.accountHash,
    result,
    ttlSeconds: 7 * 86400,
    now: input.now,
  });
}

/** Offline planner execution deps: injected client (mocked fetch) + token. */
export function plannerDeps(
  fetchFn: KeywordPlannerFetch,
  now?: Date,
): SelectiveEnrichmentDeps {
  return {
    googleAdsKeywordPlannerClient: new KeywordPlannerClient({ fetchFn }),
    googleAdsKeywordPlannerTokenProvider: async () => "test-access-token",
    googleAdsKeywordPlannerNow: now ?? new Date("2026-11-29T00:00:00.000Z"),
    mangoolsClient: offlineMangoolsClient(),
  };
}

function makeMangoolsPool(remaining: number) {
  return {
    limit: remaining,
    remaining,
    welcomeLimit: remaining,
    welcomeRemaining: remaining,
    dailyLimit: 0,
    dailyRemaining: 0,
    resetInSeconds: null,
    chargeSource: "welcome" as const,
  };
}

/** Structurally-safe offline Mangools mock (repo convention: `as never`).
 *  Only the methods the selective enrichment pipeline actually calls. */
export function offlineMangoolsClient(): MangoolsClient {
  const limits = () => ({
    serpsRemaining: 5,
    serpsLimit: 5,
    keywordsRemaining: 5,
    keywordsLimit: 5,
    linksRemaining: 500,
    linksLimit: 500,
    sitesRemaining: 5,
    sitesLimit: 5,
    pools: {
      serps: makeMangoolsPool(5),
      keywords: makeMangoolsPool(5),
      links: makeMangoolsPool(500),
      sites: makeMangoolsPool(5),
    },
    reqsPerShortPeriod: 60,
    competitorKeywordsRows: null,
    relatedKeywordsRows: null,
    highestPlan: "basic",
    platformPlan: "basic",
    upgradedAccount: true,
    verifiedReducedDailyBilling: false,
    raw: {},
    authenticated: true,
    verifiedViaAuthEndpoint: true,
  });
  return {
    verifyAuthAndGetLimits: async () => limits(),
    getLimits: async () => limits(),
    getSerpDifficulty: () => {
      throw new Error("offline suite never dispatches Mangools lookups");
    },
  } as never;
}
