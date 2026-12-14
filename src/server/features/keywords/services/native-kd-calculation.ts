/**
 * Native KD On-Demand Calculation Pipeline (single & selected-keyword batch).
 *
 * Strictly operator-triggered: never runs automatically on page load, discovery,
 * settings access, or cron. Reuses existing Serper quota reservations, SSRF/robots
 * page-structure analyzer, OPR gating, and governed R2 retention.
 * Zero writes to production Mangools/SE Ranking `keywordDifficulty` fields.
 */
import { z } from "zod";
import { resolveEffectiveSerpProviderConfig } from "@/server/features/settings/services/SerpProviderSettingsService";
import {
  buildNativeKdNormalizedScopeKey,
  NativeKdEvidenceRepository,
  type NativeKdScopeInput,
} from "@/server/features/keywords/repositories/NativeKdEvidenceRepository";
import {
  createDefaultNativeKdConfig,
  getKeywordDifficultySettingsView,
  type NativeKdGovernanceConfig,
} from "@/server/features/settings/services/KeywordDifficultySettingsService";
import { enrichWithOpenPageRank } from "@/server/features/openpagerank/OpenPageRankService";
import { type NativeKdRetainedRecord } from "@/server/lib/keyword-difficulty/native-kd-governance";
import {
  inferNativeKdIntent,
  normalizeNativeKdText,
} from "@/server/lib/keyword-difficulty/native-kd-v2-arabic";
import {
  evaluateNativeKdV2,
  NATIVE_KD_LICENSING_DECISION,
} from "@/server/lib/keyword-difficulty/native-kd-v2-models";
import {
  analyzePublicPageStructureSafely,
  type SafePageStructureResult,
} from "@/server/lib/keyword-difficulty/stage-a-page-structure";
import { normalizeUrlEvidenceKey } from "@/server/lib/keyword-difficulty/url-normalizer";
import { fetchSerperOrganic } from "./native-kd-serper-parser";
import {
  buildNativeKdV2InputFromSerp,
  buildRetainedNativeKdRecord,
} from "./native-kd-record-builder";

const inFlightScopes = new Map<string, Promise<NativeKdKeywordOutcome>>();

export const nativeKdRequestItemSchema = z.object({
  keyword: z.string().trim().min(1).max(240),
  declaredIntent: z
    .enum(["informational", "commercial", "transactional"])
    .optional(),
});

export const nativeKdBatchInputSchema = z.object({
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
  locationCode: z.union([z.literal(2818), z.literal(2682)]),
  languageCode: z.enum(["ar", "en"]),
  items: z.array(nativeKdRequestItemSchema).min(1).max(50),
  forceRefresh: z.boolean().default(false),
  confirmQuotaSpend: z.boolean().default(false),
});

export type NativeKdQuotaEstimate = {
  mode: NativeKdGovernanceConfig["mode"];
  manualCalculationEnabled: boolean;
  oprDerivedScoringAllowed: boolean;
  uniqueKeywordCount: number;
  reusableRetainedCount: number;
  liveSerperSearchesRequired: number;
  estimatedMaxUrlsToCrawl: number;
  estimatedMaxCrawlerRequests: number;
  estimatedMaxOprDomains: number;
  serperConfigured: boolean;
  requiresConfirmation: boolean;
  blockedReason: string | null;
  engineCState: {
    status: "inactive_blocked";
    activationAllowed: false;
    numericKd: null;
  };
};

export type NativeKdKeywordOutcome = {
  keyword: string;
  normalizedScopeKey: string;
  status:
    | "calculated_live"
    | "reused_retained"
    | "abstained"
    | "failed"
    | "cancelled"
    | "blocked";
  persisted: boolean;
  persistenceReason: string;
  record: NativeKdRetainedRecord | null;
  errorMessage: string | null;
};

function dedupeItems(
  items: readonly z.infer<typeof nativeKdRequestItemSchema>[],
) {
  const seen = new Set<string>();
  const out: z.infer<typeof nativeKdRequestItemSchema>[] = [];
  for (const item of items) {
    const key = normalizeNativeKdText(item.keyword);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function inferDefaultIntent(
  keyword: string,
): "informational" | "commercial" | "transactional" {
  const inferred = inferNativeKdIntent(null, keyword);
  return inferred === "transactional" ||
    inferred === "commercial" ||
    inferred === "informational"
    ? inferred
    : "commercial";
}

async function resolveScopeEligibility(
  input: z.infer<typeof nativeKdBatchInputSchema>,
) {
  const settings = await getKeywordDifficultySettingsView({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  const cfg = settings.nativeKd ?? createDefaultNativeKdConfig();
  const serperCfg = await resolveEffectiveSerpProviderConfig({
    provider: "serper",
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  const uniqueItems = dedupeItems(input.items);
  const reusable = new Map<string, NativeKdRetainedRecord>();
  const pending: typeof uniqueItems = [];
  for (const item of uniqueItems) {
    const scope: NativeKdScopeInput = {
      organizationId: input.organizationId,
      projectId: input.projectId,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      keyword: item.keyword,
    };
    const hit = !input.forceRefresh
      ? await NativeKdEvidenceRepository.getRecord(scope)
      : { status: "missing" as const, record: null };
    if (hit.status === "fresh")
      reusable.set(buildNativeKdNormalizedScopeKey(scope), hit.record);
    else pending.push(item);
  }
  let blockedReason: string | null = null;
  if (cfg.mode === "disabled" || !cfg.manualCalculationEnabled) {
    blockedReason =
      "Native KD manual calculation is disabled in Keyword Difficulty Settings.";
  } else if (uniqueItems.length > cfg.maxKeywordsPerOperation) {
    blockedReason = `Requested ${uniqueItems.length} unique keywords exceeds maxKeywordsPerOperation (${cfg.maxKeywordsPerOperation}).`;
  } else if (
    pending.length > 0 &&
    (!serperCfg.configured || !serperCfg.enabled || !serperCfg.apiKey)
  ) {
    blockedReason =
      "Serper is not configured or enabled for live SERP retrieval.";
  }
  return { cfg, serperCfg, uniqueItems, reusable, pending, blockedReason };
}

export async function estimateNativeKdQuota(
  raw: z.input<typeof nativeKdBatchInputSchema>,
): Promise<NativeKdQuotaEstimate> {
  const input = nativeKdBatchInputSchema.parse(raw);
  const { cfg, serperCfg, uniqueItems, reusable, pending, blockedReason } =
    await resolveScopeEligibility(input);
  const maxUrls = Math.min(cfg.maxCrawlerUrlsPerOperation, pending.length * 10);
  return {
    mode: cfg.mode,
    manualCalculationEnabled: cfg.manualCalculationEnabled,
    oprDerivedScoringAllowed:
      NATIVE_KD_LICENSING_DECISION.openPageRank.oprDerivedScoringAllowed,
    uniqueKeywordCount: uniqueItems.length,
    reusableRetainedCount: reusable.size,
    liveSerperSearchesRequired: pending.length,
    estimatedMaxUrlsToCrawl: maxUrls,
    estimatedMaxCrawlerRequests: Math.min(
      cfg.maxCrawlerRequestsPerOperation,
      maxUrls * 3,
    ),
    estimatedMaxOprDomains:
      cfg.mode === "experimental_opr_enhanced" &&
      NATIVE_KD_LICENSING_DECISION.openPageRank.oprDerivedScoringAllowed
        ? Math.min(100, pending.length * 10)
        : 0,
    serperConfigured: serperCfg.configured && serperCfg.enabled,
    requiresConfirmation: pending.length > 0,
    blockedReason,
    engineCState: {
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    },
  };
}

export async function calculateNativeKdBatch(
  raw: z.input<typeof nativeKdBatchInputSchema>,
  deps?: {
    serperFetchFn?: typeof fetch;
    crawlFetchFn?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<{
  estimate: NativeKdQuotaEstimate;
  outcomes: NativeKdKeywordOutcome[];
  crawlerRequestsUsed: number;
}> {
  const input = nativeKdBatchInputSchema.parse(raw);
  const { cfg, serperCfg, uniqueItems, reusable, pending, blockedReason } =
    await resolveScopeEligibility(input);
  const estimate = await estimateNativeKdQuota(raw);
  if (blockedReason) {
    return {
      estimate,
      crawlerRequestsUsed: 0,
      outcomes: uniqueItems.map((it) => ({
        keyword: it.keyword,
        normalizedScopeKey: buildNativeKdNormalizedScopeKey({
          locationCode: input.locationCode,
          languageCode: input.languageCode,
          keyword: it.keyword,
        }),
        status: "blocked",
        persisted: false,
        persistenceReason: "Operation blocked.",
        record: null,
        errorMessage: blockedReason,
      })),
    };
  }
  if (pending.length > 0 && !input.confirmQuotaSpend) {
    throw new Error(
      `Explicit operator confirmation required before consuming ${pending.length} live Serper search(es).`,
    );
  }
  if (
    cfg.mode === "experimental_opr_enhanced" &&
    NATIVE_KD_LICENSING_DECISION.openPageRank.oprDerivedScoringAllowed
  ) {
    await enrichWithOpenPageRank({
      organizationId: input.organizationId,
      projectId: input.projectId,
      targets: [],
      includeHistory: false,
    });
  }
  let crawlerRequestsUsed = 0;
  const crawledCache = new Map<string, SafePageStructureResult>();
  const outcomes: NativeKdKeywordOutcome[] = [];

  for (const item of uniqueItems) {
    if (deps?.signal?.aborted) {
      outcomes.push({
        keyword: item.keyword,
        normalizedScopeKey: buildNativeKdNormalizedScopeKey({
          locationCode: input.locationCode,
          languageCode: input.languageCode,
          keyword: item.keyword,
        }),
        status: "cancelled",
        persisted: false,
        persistenceReason: "Cancelled",
        record: null,
        errorMessage: "Cancelled by operator.",
      });
      continue;
    }
    const scopeKey = buildNativeKdNormalizedScopeKey({
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      keyword: item.keyword,
    });
    const cached = reusable.get(scopeKey);
    if (cached) {
      outcomes.push({
        keyword: item.keyword,
        normalizedScopeKey: scopeKey,
        status: "reused_retained",
        persisted: true,
        persistenceReason: `Reused retained record (${cached.retentionPolicyId}).`,
        record: cached,
        errorMessage: null,
      });
      continue;
    }
    const flightKey = `${input.organizationId}:${input.projectId}:${scopeKey}`;
    const existing = inFlightScopes.get(flightKey);
    if (existing) {
      outcomes.push(await existing);
      continue;
    }
    const runOne = (async (): Promise<NativeKdKeywordOutcome> => {
      try {
        const serpEvidence = await fetchSerperOrganic({
          keyword: item.keyword,
          locationCode: input.locationCode,
          languageCode: input.languageCode,
          organizationId: input.organizationId,
          projectId: input.projectId,
          apiKey: serperCfg.apiKey ?? "",
          creditSettings: serperCfg.creditSettings,
          fetchFn: deps?.serperFetchFn,
          signal: deps?.signal,
        });
        const rows = serpEvidence.rows;
        for (const row of rows) {
          const crawlKey =
            normalizeUrlEvidenceKey(row.url).canonicalUrl ?? row.url;
          if (deps?.signal?.aborted || crawledCache.has(crawlKey)) continue;
          if (
            crawledCache.size >= cfg.maxCrawlerUrlsPerOperation ||
            crawlerRequestsUsed >= cfg.maxCrawlerRequestsPerOperation
          )
            break;
          const countingFetch: typeof fetch = (u, init) => {
            crawlerRequestsUsed += 1;
            const fn =
              deps?.crawlFetchFn ??
              ((url: RequestInfo | URL, i?: RequestInit) => fetch(url, i));
            return fn(u, init);
          };
          const parsed = await analyzePublicPageStructureSafely({
            url: row.url,
            keyword: item.keyword,
            fetchFn: countingFetch,
            minHostSpacingMs: 0,
          });
          crawledCache.set(crawlKey, parsed);
        }
        const intent = item.declaredIntent ?? inferDefaultIntent(item.keyword);
        const v2Input = buildNativeKdV2InputFromSerp({
          keyword: item.keyword,
          locationCode: input.locationCode,
          languageCode: input.languageCode,
          declaredIntent: intent,
          rows,
          crawled: crawledCache,
          serpFeatureProvenance: serpEvidence.serpFeatureProvenance,
        });
        const evaluated = evaluateNativeKdV2(v2Input);
        const record = buildRetainedNativeKdRecord({
          organizationId: input.organizationId,
          projectId: input.projectId,
          keyword: item.keyword,
          locationCode: input.locationCode,
          languageCode: input.languageCode,
          declaredIntent: intent,
          rows,
          crawled: crawledCache,
          evaluated,
          retentionPolicyId: cfg.retentionPolicyId,
          freshnessHours: cfg.evidenceFreshnessHours,
          serpDiagnostics: serpEvidence.diagnostics,
        });
        const saved = await NativeKdEvidenceRepository.saveRecord(record);
        return {
          keyword: item.keyword,
          normalizedScopeKey: scopeKey,
          status: record.abstained ? "abstained" : "calculated_live",
          persisted: saved.persisted,
          persistenceReason: saved.reason,
          record,
          errorMessage: null,
        };
      } catch (err) {
        return {
          keyword: item.keyword,
          normalizedScopeKey: scopeKey,
          status: deps?.signal?.aborted ? "cancelled" : "failed",
          persisted: false,
          persistenceReason: "Not persisted on failure.",
          record: null,
          errorMessage:
            err instanceof Error ? err.message : "Unknown calculation failure",
        };
      }
    })();
    inFlightScopes.set(flightKey, runOne);
    try {
      outcomes.push(await runOne);
    } finally {
      inFlightScopes.delete(flightKey);
    }
  }
  return { estimate, outcomes, crawlerRequestsUsed };
}
