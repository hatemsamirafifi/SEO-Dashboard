/**
 * Stage A Native SERP KD live-pilot shared helpers (`candidate_a_only`).
 *
 * Constants, CLI/approval gate, result-intent heuristics, SERP response
 * parsing, and organic-URL deduplication. Local-only: never performs provider
 * HTTP and never prints the Serper API key.
 */
import { z } from "zod";
import { normalizeUrl } from "@/server/lib/audit/url-utils";
import type {
  SafePageStructureResult,
  SafePageStructureStatus,
} from "@/server/lib/keyword-difficulty/stage-a-page-structure";

export const STAGE_A_APPROVAL_DIGEST_SHA256 =
  "44d3caa5f116db788dae4de05f821488c90ad2755fc0d337355af05ab12eea36";
export const STAGE_A_ORGANIZATION_ID = "delegated-local-admin";
export const STAGE_A_PROJECT_ID = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
export const STAGE_A_DEFAULT_OUT_DIR =
  "/home/hatem/.gemini/antigravity/brain/7f3ded2b-7e5a-41c7-b163-bf15cf4fe29a/scratch/stage-a-live-run";
export const STAGE_A_SERPER_DAILY_LIMIT = 50;
export const STAGE_A_SERPER_MONTHLY_LIMIT = 500;
export const STAGE_A_MAX_SERPER_REQUESTS = 20;
export const STAGE_A_MAX_UNIQUE_CRAWL_URLS = 200;
export const STAGE_A_MAX_CRAWLER_HTTP_REQUESTS = 600;
export const STAGE_A_MIN_HEADROOM = 20;
export const STAGE_A_SERPER_ENDPOINT = "https://google.serper.dev/search";
export const STAGE_A_SERPER_DEVICE_PROVENANCE =
  "default_unverified_no_device_param" as const;
export const STAGE_A_VALIDATION_STATUS =
  "validation_pending_human_review" as const;

export type StageACliOptions = {
  execute: boolean;
  approvalDigest: string | null;
  confirmSerperFreeBalanceGte20: boolean;
  outDir: string;
};

export type SerpFeatures = {
  hasAds: boolean;
  hasLocalPack: boolean;
  hasShopping: boolean;
  hasAiOverview: boolean;
  hasKnowledgeGraph: boolean;
  hasFeaturedSnippet: boolean;
};

export const EMPTY_SERP_FEATURES: SerpFeatures = {
  hasAds: false,
  hasLocalPack: false,
  hasShopping: false,
  hasAiOverview: false,
  hasKnowledgeGraph: false,
  hasFeaturedSnippet: false,
};

export type OrganicItem = {
  rank: number;
  url: string;
  title: string | null;
  snippet: string | null;
};

export type SerperCredentials = {
  apiKey: string;
  dailyLimit: number;
  monthlyLimit: number;
  projectId: string;
  organizationId: string;
};

export type CredentialLoadResult =
  | { ok: true; credentials: SerperCredentials }
  | { ok: false; reason: string };

export type SerperQuotaSnapshot = {
  dayKey: string;
  monthKey: string;
  dailySpentUnits: number;
  dailyEventCount: number;
  monthlySpentUnits: number;
  monthlyEventCount: number;
  activeReservedCount: number;
  activeUncertainCount: number;
  dailyLimit: number;
  monthlyLimit: number;
  dailyRemaining: number;
  monthlyRemaining: number;
  headroomOk: boolean;
  blockers: string[];
};

export type SerpCrawlResult = {
  uniqueUrls: string[];
  keywordByUrl: Map<string, string>;
  byUrl: Map<string, SafePageStructureResult>;
  breakdown: Record<SafePageStructureStatus, number>;
  crawlerHttpRequests: number;
  capReached: boolean;
  overflowUrlCount: number;
};

export function parseStageACliArgs(argv: readonly string[]): StageACliOptions {
  const options: StageACliOptions = {
    execute: false,
    approvalDigest: null,
    confirmSerperFreeBalanceGte20: false,
    outDir: STAGE_A_DEFAULT_OUT_DIR,
  };
  let dryRun = false;
  for (const arg of argv) {
    if (arg === "--execute") options.execute = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--confirm-serper-free-balance-gte-20")
      options.confirmSerperFreeBalanceGte20 = true;
    else if (arg.startsWith("--approval-digest="))
      options.approvalDigest = arg.slice("--approval-digest=".length);
    else if (arg.startsWith("--out-dir="))
      options.outDir = arg.slice("--out-dir=".length);
    else throw new Error(`Unknown Stage A CLI argument: ${arg}`);
  }
  if (options.execute && dryRun)
    throw new Error("--execute and --dry-run are mutually exclusive.");
  if (dryRun) options.execute = false;
  return options;
}

export function assertStageAExecutionGate(options: StageACliOptions): void {
  if (!options.execute) return;
  const problems: string[] = [];
  if (options.approvalDigest !== STAGE_A_APPROVAL_DIGEST_SHA256) {
    problems.push(
      "--approval-digest must equal the exact candidate_a_only digest",
    );
  }
  if (!options.confirmSerperFreeBalanceGte20) {
    problems.push("--confirm-serper-free-balance-gte-20 is required");
  }
  if (problems.length > 0) {
    throw new Error(
      `Refusing --execute before any network call or DB write: ${problems.join("; ")}. Required: --execute --approval-digest=${STAGE_A_APPROVAL_DIGEST_SHA256} --confirm-serper-free-balance-gte-20`,
    );
  }
}

export function assertStageAPlanDigest(actual: string): void {
  if (actual !== STAGE_A_APPROVAL_DIGEST_SHA256) {
    throw new Error(
      `Stage A plan digest mismatch: expected ${STAGE_A_APPROVAL_DIGEST_SHA256}, got ${actual}`,
    );
  }
}

export function tryParseJson(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return null;
  }
}

function normalizeIntentText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670]/gu, "")
    .replace(/[أإآ]/gu, "ا")
    .replace(/ى/gu, "ي")
    .replace(/ة/gu, "ه");
}

const INFORMATIONAL_TOKENS = [
  "guide",
  "wiki",
  "faq",
  "ما هو",
  "شروط",
  "مقاسات",
  "الفرق",
  "فحص",
].map(normalizeIntentText);
const TRANSACTIONAL_TOKENS = [
  "سعر",
  "اسعار",
  "حجز",
  "للبيع",
  "شراء",
  "توصيل",
  "اطلب",
  "تغليف",
  "تركيب",
  "تصليح",
  "تجهيز",
].map(normalizeIntentText);
const COMMERCIAL_TOKENS = [
  "افضل",
  "شركات",
  "عروض",
  "متجر",
  "مقارنة",
  "cost",
  "contractor",
  "review",
  "best",
].map(normalizeIntentText);

export type InferredResultIntent =
  | "informational"
  | "commercial"
  | "transactional"
  | "mixed"
  | null;

export function inferResultIntent(
  url: string,
  title: string | null,
): InferredResultIntent {
  const haystack = normalizeIntentText(`${url} ${title ?? ""}`);
  const informational = INFORMATIONAL_TOKENS.some((token) =>
    haystack.includes(token),
  );
  const transactional = TRANSACTIONAL_TOKENS.some((token) =>
    haystack.includes(token),
  );
  const commercial = COMMERCIAL_TOKENS.some((token) =>
    haystack.includes(token),
  );
  const hitCount = [informational, transactional, commercial].filter(
    Boolean,
  ).length;
  if (hitCount === 0) return null;
  if (hitCount > 1) return "mixed";
  if (informational) return "informational";
  if (transactional) return "transactional";
  return "commercial";
}

const organicItemSchema = z.object({
  position: z.number().optional(),
  title: z.string().optional(),
  link: z.string().optional(),
  snippet: z.string().optional(),
});
const organicResponseSchema = z.object({
  organic: z.array(organicItemSchema).optional(),
});
const responseRecordSchema = z.record(z.string(), z.unknown());
const creditsResponseSchema = z.object({ credits: z.number() });

export function parseOrganicResults(data: unknown): OrganicItem[] {
  const parsed = organicResponseSchema.safeParse(data);
  if (!parsed.success || !parsed.data.organic) return [];
  return parsed.data.organic
    .map((row, index) => ({
      rank: Math.min(20, Math.max(1, Math.round(row.position ?? index + 1))),
      url: row.link?.trim() ?? "",
      title: row.title?.trim() ?? null,
      snippet: row.snippet?.trim() ?? null,
    }))
    .filter((row) => row.url.length > 0)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 10);
}

function isPresent(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "object" && value !== null)
    return Object.keys(value).length > 0;
  return false;
}

export function parseSerperFeatures(data: unknown): SerpFeatures {
  const parsed = responseRecordSchema.safeParse(data);
  const record = parsed.success ? parsed.data : {};
  return {
    hasAds: isPresent(record.ads),
    hasLocalPack: isPresent(record.places) || isPresent(record.localPack),
    hasShopping: isPresent(record.shopping),
    hasAiOverview:
      isPresent(record.aiOverview) || isPresent(record.ai_overview),
    hasKnowledgeGraph:
      isPresent(record.knowledgeGraph) || isPresent(record.knowledge_graph),
    hasFeaturedSnippet:
      isPresent(record.answerBox) || isPresent(record.answer_box),
  };
}

export function parseSerperCredits(data: unknown): number | null {
  const parsed = creditsResponseSchema.safeParse(data);
  return parsed.success ? parsed.data.credits : null;
}

export function hasVerifiedNonChargeEvidence(
  status: number,
  body: string,
): boolean {
  if (![400, 401, 402, 403, 429].includes(status)) return false;
  const trimmed = body.trim();
  if (!trimmed || trimmed.startsWith("<")) return false;
  let message = trimmed;
  const parsed = z
    .object({ message: z.string() })
    .safeParse(tryParseJson(trimmed));
  if (parsed.success) message = parsed.data.message;
  if (status === 401 || status === 403) {
    return /unauthoriz|invalid api key|forbidden|authentication/iu.test(
      message,
    );
  }
  if (status === 400 || status === 402) {
    return /not enough credits|insufficient|quota exhausted|credit/iu.test(
      message,
    );
  }
  return /too many requests|rate limit|not enough credits|insufficient|quota exhausted|credit/iu.test(
    message,
  );
}

export function collectUniqueOrganicUrls(
  keywordResults: readonly { keyword: string; items: readonly OrganicItem[] }[],
): {
  uniqueUrls: string[];
  keywordByUrl: Map<string, string>;
  overflowUrlCount: number;
} {
  const seen = new Set<string>();
  const uniqueUrls: string[] = [];
  const keywordByUrl = new Map<string, string>();
  let overflowUrlCount = 0;
  for (const result of keywordResults) {
    for (const item of result.items) {
      const normalized = normalizeUrl(item.url);
      if (!normalized || seen.has(normalized)) continue;
      if (uniqueUrls.length >= STAGE_A_MAX_UNIQUE_CRAWL_URLS) {
        overflowUrlCount += 1;
        continue;
      }
      seen.add(normalized);
      uniqueUrls.push(normalized);
      keywordByUrl.set(normalized, result.keyword);
    }
  }
  return { uniqueUrls, keywordByUrl, overflowUrlCount };
}
