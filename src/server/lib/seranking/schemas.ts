/* eslint-disable eslint/max-lines — vendor schema surface; see SeRankingSettingsService.ts for the same repo-wide pattern on contract-wide files. */
/* eslint-disable eslint/max-lines -- vendor response schemas kept in one pure module; file legitimately exceeds 400 code lines (same pattern as SeRankingSettingsService.ts) */
import { z } from "zod";
import type {
  SeRankingExpirationDateSource,
  SeRankingSubscription,
  SeRankingSubscriptionExpirationEvidence,
  SeRankingSubscriptionStatus,
} from "./types";

// Vendor numeric strings are accepted. Blank strings, booleans and invalid
// values carry no measurement and must not become a measured zero.
const optionalKeywordMetric = z
  .unknown()
  .transform((value) => {
    const measurement =
      typeof value === "number"
        ? value
        : typeof value === "string" && value.trim()
          ? Number(value)
          : NaN;
    return Number.isFinite(measurement) && measurement >= 0
      ? measurement
      : null;
  })
  .optional()
  .default(null);

/**
 * Same strict non-negative numeric rule as `optionalKeywordMetric`: a finite
 * non-negative number or numeric string becomes a number (`0` stays `0`);
 * `null`/undefined/blank strings/booleans/NaN/negatives become `null`.
 */
const optionalAuthorityMetric = optionalKeywordMetric;

/** Strict non-negative integer variant (refdomain counts, `0` stays `0`). */
const optionalNonNegativeIntMetric = z
  .unknown()
  .transform((value) => {
    const measurement =
      typeof value === "number"
        ? value
        : typeof value === "string" && value.trim()
          ? Number(value)
          : NaN;
    return Number.isSafeInteger(measurement) && measurement >= 0
      ? measurement
      : null;
  })
  .optional()
  .default(null);

export const seRankingHistoryTrendItemSchema = z.object({
  date: z.string(),
  volume: optionalKeywordMetric,
});

export const seRankingHistoryTrendSchema = z
  .preprocess((val) => {
    if (val == null) return [];
    if (Array.isArray(val)) return val;
    if (typeof val === "object") {
      return Object.entries(val as Record<string, unknown>).map(
        ([date, volume]) => ({
          date,
          volume,
        }),
      );
    }
    return [];
  }, z.array(seRankingHistoryTrendItemSchema))
  .catch([])
  .transform((items) =>
    items.flatMap(({ date, volume }) =>
      volume === null ? [] : [{ date, volume }],
    ),
  );

function parseSeRankingIntent(item: unknown): string | null {
  if (item == null) return null;
  let value: unknown = item;
  if (typeof item === "object") {
    const fields: Record<string, unknown> = { ...item };
    value = fields.name ?? fields.id ?? fields.value;
  }
  if (typeof value !== "string" && typeof value !== "number") return null;
  const val = String(value).trim().toLowerCase();
  if (val === "i" || val === "1" || val.includes("inform"))
    return "informational";
  if (val === "c" || val === "3" || val.includes("commerc"))
    return "commercial";
  if (val === "t" || val === "4" || val.includes("transact"))
    return "transactional";
  if (val === "n" || val === "2" || val.includes("navig"))
    return "navigational";
  if (val === "l" || val === "local") return "local";
  return null;
}

function mapSeRankingIntents(raw: unknown): string[] {
  const items: unknown[] = Array.isArray(raw) ? raw : [raw];
  return [
    ...new Set(
      items.map(parseSeRankingIntent).filter((intent) => intent !== null),
    ),
  ];
}

export function mapSeRankingIntent(raw: unknown): string | null {
  return mapSeRankingIntents(raw)[0] ?? null;
}

/** Trimmed non-empty string, or `null` (covers missing/blank/non-string). */
function nonEmptyTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Same strict non-negative rule as `optionalKeywordMetric`; `0` stays `0`. */
function parseOptionalUnits(value: unknown): number | null {
  const measurement =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : NaN;
  return Number.isFinite(measurement) && measurement >= 0 ? measurement : null;
}

/** Fail-closed status map: only exact (case-insensitive) matches pass. */
const SUBSCRIPTION_STATUS_BY_RAW: Record<string, SeRankingSubscriptionStatus> =
  {
    active: "active",
    inactive: "inactive",
    expired: "expired",
    disabled: "disabled",
  };

/** Expiration-date source when both (or neither) spellings are present. */
function resolveExpDateSource(
  canonicalExp: string | null,
  misspelledExp: string | null,
): SeRankingExpirationDateSource {
  if (canonicalExp && misspelledExp) {
    return canonicalExp === misspelledExp
      ? "both_matching"
      : "both_conflicting";
  }
  return canonicalExp
    ? "expiration_date"
    : misspelledExp
      ? "expiraton_date"
      : "missing";
}

const seRankingSubscriptionInfoSchema = z
  .object({
    status: z.unknown().optional(),
    start_date: z.unknown().optional(),
    expiration_date: z.unknown().optional(),
    expiraton_date: z.unknown().optional(),
    units_limit: z.unknown().optional(),
    units_left: z.unknown().optional(),
  })
  .passthrough();

/**
 * SE Ranking `/v1/account/subscription` (Phase 4B): accepts both the
 * documented `subscription_info` wrapper and a flat top-level shape. Units
 * ride through as `z.unknown()` — `z.coerce.number()` fabricated a `0`
 * balance from `""`/`null`. Fail-closed: `{}`/unrelated objects are rejected;
 * missing/blank/unrecognized `status` becomes `"unknown"` (NEVER
 * `"active"`); misspelled upstream `expiraton_date` is captured as evidence
 * while canonical `expiration_date` always wins; nominal unused credits are
 * not spendable on non-active subscriptions.
 */
export const seRankingSubscriptionSchema = z
  .object({
    subscription_info: seRankingSubscriptionInfoSchema.nullable().optional(),
    status: z.unknown().optional(),
    start_date: z.unknown().optional(),
    expiration_date: z.unknown().optional(),
    expiraton_date: z.unknown().optional(),
    units_limit: z.unknown().optional(),
    units_left: z.unknown().optional(),
  })
  .passthrough()
  .refine(
    (data) =>
      (data.subscription_info !== null &&
        data.subscription_info !== undefined &&
        typeof data.subscription_info === "object") ||
      data.status !== undefined ||
      data.units_left !== undefined ||
      data.units_limit !== undefined ||
      data.start_date !== undefined ||
      data.expiration_date !== undefined ||
      data.expiraton_date !== undefined,
    {
      message:
        "Invalid SE Ranking subscription response: expected subscription_info or status/units fields",
    },
  )
  .transform((data): SeRankingSubscription => {
    const sub = data.subscription_info ?? undefined;

    // FAIL-CLOSED status: sub first, then top level; never an "active" default.
    const rawStatus =
      nonEmptyTrimmedString(sub?.status) ?? nonEmptyTrimmedString(data.status);
    const status =
      rawStatus === null
        ? "unknown"
        : (SUBSCRIPTION_STATUS_BY_RAW[rawStatus.toLowerCase()] ?? "unknown");
    const start_date =
      nonEmptyTrimmedString(sub?.start_date) ??
      nonEmptyTrimmedString(data.start_date) ??
      undefined;

    // Canonical `expiration_date` ALWAYS beats misspelled `expiraton_date`.
    const canonicalExp =
      nonEmptyTrimmedString(sub?.expiration_date) ??
      nonEmptyTrimmedString(data.expiration_date);
    const misspelledExp =
      nonEmptyTrimmedString(sub?.expiraton_date) ??
      nonEmptyTrimmedString(data.expiraton_date);
    const expiration_date = canonicalExp ?? misspelledExp ?? undefined;
    const expirationEvidence: SeRankingSubscriptionExpirationEvidence = {
      expiration_date: canonicalExp ?? null,
      expiraton_date: misspelledExp ?? null,
      conflict: Boolean(
        canonicalExp && misspelledExp && canonicalExp !== misspelledExp,
      ),
      source: resolveExpDateSource(canonicalExp, misspelledExp),
    };

    // Strict numeric parsing (sub first, top-level fallback per field).
    const nominalUnitsLeft =
      parseOptionalUnits(sub?.units_left) ??
      parseOptionalUnits(data.units_left);
    const nominalUnitsLimit =
      parseOptionalUnits(sub?.units_limit) ??
      parseOptionalUnits(data.units_limit);

    // Nominal balance is only spendable on an ACTIVE subscription.
    const spendableUnitsLeft =
      status === "active" && nominalUnitsLeft !== null
        ? nominalUnitsLeft
        : status === "expired" || status === "disabled" || status === "inactive"
          ? 0
          : null;

    return {
      status,
      rawStatus,
      start_date,
      expiration_date,
      expirationEvidence,
      nominalUnitsLeft,
      nominalUnitsLimit,
      spendableUnitsLeft,
      units_limit: nominalUnitsLimit,
      units_left: nominalUnitsLeft,
    };
  });

export const seRankingKeywordExportItemSchema = z
  .object({
    keyword: z.string().trim().min(1),
    is_data_found: z.boolean().optional(),
    volume: optionalKeywordMetric,
    cpc: optionalKeywordMetric,
    competition: optionalKeywordMetric,
    difficulty: optionalKeywordMetric,
    intent: z.unknown().optional().transform(mapSeRankingIntent),
    intents: z.unknown().optional(),
    history_trend: seRankingHistoryTrendSchema,
  })
  .passthrough()
  .transform((item) => {
    const found = item.is_data_found !== false;
    const intents = found
      ? mapSeRankingIntents([item.intent, ...mapSeRankingIntents(item.intents)])
      : [];
    return {
      keyword: item.keyword,
      ...(item.is_data_found === undefined
        ? {}
        : { is_data_found: item.is_data_found }),
      volume: found ? item.volume : null,
      cpc: found ? item.cpc : null,
      competition: found ? item.competition : null,
      difficulty: found ? item.difficulty : null,
      intent: intents[0] ?? null,
      ...(intents.length > 0 ? { providerIntents: intents } : {}),
      history_trend: found ? item.history_trend : [],
    };
  });

export const seRankingKeywordSuggestionItemSchema = z
  .object({
    keyword: z.string().trim().min(1),
    volume: optionalKeywordMetric,
    cpc: optionalKeywordMetric,
    competition: optionalKeywordMetric,
    difficulty: optionalKeywordMetric,
    intent: z.unknown().optional().transform(mapSeRankingIntent),
    intents: z.unknown().optional(),
    history_trend: seRankingHistoryTrendSchema,
  })
  .passthrough()
  .transform((item) => ({
    keyword: item.keyword,
    volume: item.volume,
    cpc: item.cpc,
    competition: item.competition,
    difficulty: item.difficulty,
    intent: item.intent ?? mapSeRankingIntent(item.intents),
    history_trend: item.history_trend,
  }));

export const seRankingDomainOverviewSectionSchema = z.object({
  base_domain: z.string().optional(),
  target: z.string().optional(),
  keywords_count: z.coerce.number().nullable().optional().default(null),
  traffic_sum: z.coerce.number().nullable().optional().default(null),
  price_sum: z.coerce.number().nullable().optional().default(null),
});

export const seRankingDomainOverviewSchema = z.object({
  organic: seRankingDomainOverviewSectionSchema.optional(),
  adv: seRankingDomainOverviewSectionSchema.optional(),
});

export const seRankingDomainKeywordItemSchema = z.object({
  keyword: z.string(),
  position: z.coerce.number(),
  prev_position: z.coerce.number().nullable().optional().default(null),
  volume: z.coerce.number().nullable().optional().default(null),
  cpc: z.coerce.number().nullable().optional().default(null),
  url: z.string().nullable().optional().default(null),
  traffic: z.coerce.number().nullable().optional().default(null),
  difficulty: z.coerce.number().nullable().optional().default(null),
  intent: z
    .union([z.string(), z.array(z.string())])
    .nullable()
    .optional()
    .transform((val) => (Array.isArray(val) ? val.join(", ") : (val ?? null))),
});

export const seRankingDomainPageItemSchema = z.object({
  url: z.string(),
  traffic: z.coerce.number().nullable().optional().default(null),
  keywords_count: z.coerce.number().nullable().optional().default(null),
});

export const seRankingDomainCompetitorItemSchema = z.object({
  domain: z.string(),
  keywords_count: z.coerce.number().nullable().optional().default(null),
  common_keywords: z.coerce.number().nullable().optional().default(null),
  traffic: z.coerce.number().nullable().optional().default(null),
  total_keywords: z.coerce.number().nullable().optional().default(null),
  avg_position: z.coerce.number().nullable().optional().default(null),
  visibility: z.coerce.number().nullable().optional().default(null),
});

const seRankingBacklinksSummaryRecordSchema = z.object({
  target: z.string().trim().min(1),
  mode: z.string().optional(),
  total_backlinks: z.coerce.number().default(0),
  referring_domains: z.coerce.number().default(0),
  referring_ips: z.coerce.number().nullable().optional().default(null),
  referring_subnets: z.coerce.number().nullable().optional().default(null),
  dofollow: z.coerce.number().nullable().optional().default(null),
  nofollow: z.coerce.number().nullable().optional().default(null),
  domain_inlink_rank: z.coerce.number().nullable().optional().default(null),
  new_backlinks: z.coerce.number().nullable().optional().default(null),
  lost_backlinks: z.coerce.number().nullable().optional().default(null),
  text_links: z.coerce.number().nullable().optional().default(null),
  image_links: z.coerce.number().nullable().optional().default(null),
  redirect_links: z.coerce.number().nullable().optional().default(null),
});

function unwrapBacklinksSummaryItem(raw: unknown): unknown {
  if (Array.isArray(raw)) {
    return raw.length > 0 ? raw[0] : null;
  }
  if (typeof raw !== "object" || raw === null) return raw;
  const record = raw as Record<string, unknown>;
  if (Array.isArray(record.summary)) {
    return record.summary.length > 0 ? record.summary[0] : null;
  }
  if (Array.isArray(record.data)) {
    return record.data.length > 0 ? record.data[0] : null;
  }
  return record;
}

function normalizeBacklinksSummaryAliases(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  const item = value as Record<string, unknown>;
  return {
    ...item,
    total_backlinks: item.total_backlinks ?? item.backlinks,
    referring_domains: item.referring_domains ?? item.refdomains,
    referring_ips: item.referring_ips ?? item.ips,
    referring_subnets: item.referring_subnets ?? item.subnets,
    dofollow: item.dofollow ?? item.dofollow_backlinks,
    nofollow: item.nofollow ?? item.nofollow_backlinks,
    domain_inlink_rank: item.domain_inlink_rank ?? item.inlink_rank,
    text_links: item.text_links ?? item.text_backlinks,
    image_links: item.image_links ?? item.image_backlinks,
    redirect_links: item.redirect_links ?? item.redirect_backlinks,
  };
}

export const seRankingBacklinksSummarySchema = z.preprocess(
  (raw) => normalizeBacklinksSummaryAliases(unwrapBacklinksSummaryItem(raw)),
  seRankingBacklinksSummaryRecordSchema,
);

export const seRankingReferringDomainItemSchema = z.object({
  domain: z.string(),
  backlinks: z.coerce.number().default(0),
  inlink_rank: z.coerce.number().nullable().optional().default(null),
  dofollow: z.coerce.number().nullable().optional().default(null),
  nofollow: z.coerce.number().nullable().optional().default(null),
  first_seen: z.string().nullable().optional().default(null),
  last_seen: z.string().nullable().optional().default(null),
});

export const seRankingBacklinkItemSchema = z.object({
  source_url: z.string(),
  target_url: z.string(),
  anchor: z.string().nullable().optional().default(null),
  inlink_rank: z.coerce.number().nullable().optional().default(null),
  dofollow: z.coerce.boolean().nullable().optional().default(null),
  first_seen: z.string().nullable().optional().default(null),
  last_seen: z.string().nullable().optional().default(null),
});

export const seRankingBacklinkPageItemSchema = z.object({
  url: z.string(),
  backlinks: z.coerce.number().default(0),
  referring_domains: z.coerce.number().nullable().optional().default(null),
  inlink_rank: z.coerce.number().nullable().optional().default(null),
});

export const seRankingBacklinksHistoryItemSchema = z
  .object({
    date: z.string(),
    count: z.coerce.number().nullable().optional().default(null),
    backlinks: z.coerce.number().nullable().optional().default(null),
    referring_domains: z.coerce.number().nullable().optional().default(null),
    new: z.coerce.number().nullable().optional().default(null),
    lost: z.coerce.number().nullable().optional().default(null),
    new_backlinks: z.coerce.number().nullable().optional().default(null),
    lost_backlinks: z.coerce.number().nullable().optional().default(null),
    new_referring_domains: z.coerce
      .number()
      .nullable()
      .optional()
      .default(null),
    lost_referring_domains: z.coerce
      .number()
      .nullable()
      .optional()
      .default(null),
    inlink_rank: z.coerce.number().nullable().optional().default(null),
  })
  .passthrough();

export const seRankingAuthorityHistoryItemSchema = z
  .object({
    date: z.string(),
    inlink_rank: z.coerce.number().nullable().optional().default(null),
    trust_score: z.coerce.number().nullable().optional().default(null),
  })
  .passthrough();

/**
 * Batch URL-authority request for `POST /v1/backlinks/authority`.
 *
 * `.strict()` on purpose: the endpoint accepts ONLY a `target` array of URLs.
 * Any extra field — notably a `mode` parameter — would be rejected upstream and
 * must never be assumed, defaulted, or silently sent. The literal 100 mirrors
 * `SERANKING_BACKLINKS_BATCH_MAX_TARGETS` in `./credits` (kept separate to
 * avoid importing the credit guard into pure schemas).
 */
export const seRankingBacklinksAuthorityRequestSchema = z
  .object({
    target: z.array(z.string().trim().min(1)).min(1).max(100),
  })
  .strict();

/**
 * One page authority row: `inlink_rank` / `domain_inlink_rank` preserve `0` as
 * numeric `0` (a measured zero) while missing/null values stay `null`
 * (not measured). Extra upstream fields are tolerated via `.passthrough()`.
 */
export const seRankingBacklinksAuthorityPageSchema = z
  .object({
    url: z.string().trim().min(1),
    inlink_rank: optionalAuthorityMetric,
    domain_inlink_rank: optionalAuthorityMetric,
  })
  .passthrough();

export const seRankingBacklinksAuthorityResponseSchema = z
  .object({
    pages: z.array(seRankingBacklinksAuthorityPageSchema),
  })
  .passthrough();

/**
 * Batch refdomains-count request for `POST /v1/backlinks/refdomains/count`.
 * Unlike `/backlinks/authority`, this endpoint DOES accept an explicit
 * `mode` (`domain` | `host` | `url`) which must be chosen by the caller.
 */
export const seRankingBacklinksRefdomainsCountRequestSchema = z
  .object({
    target: z.array(z.string().trim().min(1)).min(1).max(100),
    mode: z.enum(["domain", "host", "url"]),
  })
  .strict();

/**
 * One refdomains-count row: `refdomains` preserves `0` as numeric `0` while
 * missing/null stays `null`. Extra upstream fields tolerated via passthrough.
 */
export const seRankingBacklinksRefdomainsCountItemSchema = z
  .object({
    target: z.string().trim().min(1),
    refdomains: optionalNonNegativeIntMetric,
  })
  .passthrough();

export const seRankingBacklinksRefdomainsCountResponseSchema = z
  .object({
    metrics: z.array(seRankingBacklinksRefdomainsCountItemSchema),
  })
  .passthrough();
