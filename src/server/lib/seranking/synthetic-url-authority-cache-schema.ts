/**
 * Zod schemas and pure entry-evaluation helpers for Phase 5A synthetic URL
 * authority caching (`synthetic-url-authority-cache.ts`).
 *
 * Authority scope handling (Phase 5A Task 2):
 * - `exact_specific_page_url` / `exact_verified_homepage_url` entries are
 *   page-level evidence slots.
 * - `domain_level_only` and `uncertain_or_mismatched_scope` entries are kept
 *   strictly separate (`status: "domain_level_only" | "uncertain_scope"`):
 *   they are never merged into page-level evidence and never counted as
 *   page-level cache savings.
 */
import { z } from "zod";
import {
  SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET,
  SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET,
} from "./credits-pricing";

export const COMBINED_URL_CREDITS =
  SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET +
  SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET;

/**
 * Four-way authority scope for every cached observation. Root URLs are only
 * page-level evidence when the caller explicitly attests
 * `exact_verified_homepage_url` AND the endpoint supports homepage page
 * scope; otherwise they land in `uncertain_or_mismatched_scope` so they are
 * never silently dropped and never silently merged into page-level evidence.
 */
export const authorityScopeKindSchema = z.enum([
  "exact_verified_homepage_url",
  "exact_specific_page_url",
  "domain_level_only",
  "uncertain_or_mismatched_scope",
]);
export type AuthorityScopeKind = z.infer<typeof authorityScopeKindSchema>;

const ALL_SYNTHETIC_METRICS: SyntheticUrlMetricKey[] = [
  "seranking_inlink_rank",
  "seranking_domain_inlink_rank",
  "seranking_refdomains_url",
];

const nullableAuthorityMetricSchema = z.number().int().min(0).nullable();

export const syntheticUrlAuthorityCacheEntrySchema = z.object({
  version: z.literal(1),
  syntheticOnly: z.literal(true),
  organizationId: z.string().min(1),
  billingAccountKey: z.string().min(1),
  permittedProjectIds: z.array(z.string().min(1)).min(1),
  requestedUrl: z.string().min(1),
  canonicalUrl: z.string().min(1),
  urlKind: z.enum(["specific_page_url", "root_url"]),
  /**
   * Fail-safe default for legacy entries written before scope tagging:
   * unknown scope is never treated as page-level evidence.
   */
  authorityScopeKind: authorityScopeKindSchema.default(
    "uncertain_or_mismatched_scope",
  ),
  metrics: z.object({
    seranking_inlink_rank: nullableAuthorityMetricSchema,
    seranking_domain_inlink_rank: nullableAuthorityMetricSchema,
    seranking_refdomains_url: nullableAuthorityMetricSchema,
  }),
  notEquivalentTo: z.tuple([
    z.literal("moz_pa"),
    z.literal("moz_da"),
    z.literal("mangools_lps"),
  ]),
  retentionTier: z.enum(["24h", "7d", "30d"]),
  ttlSeconds: z.number().int().positive(),
  localFetchedAtUtc: z.string().min(1),
  expiresAtUtc: z.string().min(1),
  subscriptionExpiresAtUtc: z.string().min(1).nullable(),
  authorityBasis: z.enum(["general_tos_section_8_2", "written_confirmation"]),
  writtenConfirmationReceived: z.boolean(),
});

export type SyntheticUrlAuthorityCacheEntry = z.infer<
  typeof syntheticUrlAuthorityCacheEntrySchema
>;

export type SyntheticUrlMetricKey =
  | "seranking_inlink_rank"
  | "seranking_domain_inlink_rank"
  | "seranking_refdomains_url";

export type SyntheticUrlLookupStatus =
  | "complete_hit"
  /** Page-level authority metrics present, `seranking_refdomains_url` missing. */
  | "authority_only_hit"
  /** `seranking_refdomains_url` present, both authority metrics missing. */
  | "refdomains_only_hit"
  /** Mixed partial authority evidence (one authority metric measured, one null). */
  | "partial_hit"
  | "miss"
  | "expired"
  | "unauthorized_project"
  | "invalid_entry"
  /** Stored observation is domain-scoped; kept out of page-level evidence. */
  | "domain_level_only"
  /** Stored observation's scope is uncertain/mismatched; kept out of page-level evidence. */
  | "uncertain_scope";

export type SyntheticUrlLookupEntryResult = {
  canonicalUrl: string;
  projectId: string;
  status: SyntheticUrlLookupStatus;
  metrics: SyntheticUrlAuthorityCacheEntry["metrics"] | null;
  missingMetrics: SyntheticUrlMetricKey[];
  avoidedCredits: number;
  incrementalCreditsNeeded: number;
};

export function unavailableLookupEntry(
  canonicalUrl: string,
  projectId: string,
  status: "miss" | "expired" | "unauthorized_project" | "invalid_entry",
): SyntheticUrlLookupEntryResult {
  return {
    canonicalUrl,
    projectId,
    status,
    metrics: null,
    missingMetrics: [...ALL_SYNTHETIC_METRICS],
    avoidedCredits: 0,
    incrementalCreditsNeeded: COMBINED_URL_CREDITS,
  };
}

/**
 * Domain-level or uncertain-scope stored observation on a page-level slot:
 * kept explicitly separate. No page-level fetch is planned for it and no
 * page-level cache savings are claimed, so both credit figures are 0 and the
 * metrics are never exposed as page-level evidence.
 */
export function nonPageLevelLookupEntry(
  canonicalUrl: string,
  projectId: string,
  status: "domain_level_only" | "uncertain_scope",
): SyntheticUrlLookupEntryResult {
  return {
    canonicalUrl,
    projectId,
    status,
    metrics: null,
    missingMetrics: [],
    avoidedCredits: 0,
    incrementalCreditsNeeded: 0,
  };
}

export function evaluateStoredSyntheticUrlEntry(input: {
  raw: unknown;
  organizationId: string;
  billingAccountKey: string;
  canonicalUrl: string;
  projectId: string;
  nowMs: number;
}): SyntheticUrlLookupEntryResult {
  const parsed = syntheticUrlAuthorityCacheEntrySchema.safeParse(input.raw);
  if (!parsed.success) {
    return unavailableLookupEntry(
      input.canonicalUrl,
      input.projectId,
      "invalid_entry",
    );
  }
  const entry = parsed.data;
  if (
    entry.organizationId !== input.organizationId ||
    entry.billingAccountKey !== input.billingAccountKey ||
    entry.canonicalUrl !== input.canonicalUrl
  ) {
    return unavailableLookupEntry(
      input.canonicalUrl,
      input.projectId,
      "invalid_entry",
    );
  }
  if (!entry.permittedProjectIds.includes(input.projectId)) {
    return unavailableLookupEntry(
      input.canonicalUrl,
      input.projectId,
      "unauthorized_project",
    );
  }
  // Scope check comes BEFORE expiry: a domain-level or uncertain-scope
  // observation is never merged into (or refetched as) page-level evidence,
  // even when it is also stale.
  if (
    entry.authorityScopeKind === "domain_level_only" ||
    entry.authorityScopeKind === "uncertain_or_mismatched_scope"
  ) {
    return nonPageLevelLookupEntry(
      input.canonicalUrl,
      input.projectId,
      entry.authorityScopeKind === "domain_level_only"
        ? "domain_level_only"
        : "uncertain_scope",
    );
  }
  const expMs = Date.parse(entry.expiresAtUtc);
  const subExpMs = entry.subscriptionExpiresAtUtc
    ? Date.parse(entry.subscriptionExpiresAtUtc)
    : Number.POSITIVE_INFINITY;
  if (
    !Number.isFinite(expMs) ||
    expMs <= input.nowMs ||
    !Number.isFinite(subExpMs) ||
    subExpMs <= input.nowMs
  ) {
    return unavailableLookupEntry(
      input.canonicalUrl,
      input.projectId,
      "expired",
    );
  }

  const missingMetrics: SyntheticUrlMetricKey[] = [];
  if (entry.metrics.seranking_inlink_rank === null)
    missingMetrics.push("seranking_inlink_rank");
  if (entry.metrics.seranking_domain_inlink_rank === null) {
    missingMetrics.push("seranking_domain_inlink_rank");
  }
  if (entry.metrics.seranking_refdomains_url === null)
    missingMetrics.push("seranking_refdomains_url");

  if (missingMetrics.length === 0) {
    return {
      canonicalUrl: input.canonicalUrl,
      projectId: input.projectId,
      status: "complete_hit",
      metrics: entry.metrics,
      missingMetrics: [],
      avoidedCredits: COMBINED_URL_CREDITS,
      incrementalCreditsNeeded: 0,
    };
  }

  const needsAuthority =
    entry.metrics.seranking_inlink_rank === null ||
    entry.metrics.seranking_domain_inlink_rank === null;
  const needsRefdomains = entry.metrics.seranking_refdomains_url === null;
  const incrementalCreditsNeeded =
    (needsAuthority ? SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET : 0) +
    (needsRefdomains
      ? SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET
      : 0);

  const partialStatus: SyntheticUrlLookupStatus = !needsAuthority
    ? "authority_only_hit"
    : !needsRefdomains
      ? "refdomains_only_hit"
      : "partial_hit";

  return {
    canonicalUrl: input.canonicalUrl,
    projectId: input.projectId,
    status: partialStatus,
    metrics: entry.metrics,
    missingMetrics,
    avoidedCredits: COMBINED_URL_CREDITS - incrementalCreditsNeeded,
    incrementalCreditsNeeded,
  };
}
