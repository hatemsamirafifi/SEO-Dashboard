/**
 * Scope normalization, registry construction, lookup resolution, and
 * classification helpers for `authority-batch-planner.ts`.
 */
import { canonicalizeSerpPilotUrl } from "@/server/lib/keyword-difficulty/independent-authority-pilot";
import { SERANKING_BACKLINKS_BATCH_MAX_TARGETS } from "./credits-pricing";
import { lookupSyntheticUrlAuthorityEntry } from "./synthetic-url-authority-cache";
import type {
  SyntheticUrlLookupEntryResult,
  SyntheticUrlLookupStatus,
} from "./synthetic-url-authority-cache";
import type {
  AuthorityBatchPlanScopeRow,
  AuthorityBatchPosition,
  AuthorityBatchScope,
  PlanSyntheticUrlAuthorityBatchesInput,
} from "./authority-batch-planner-types";

export type PositionScope = "page" | "domain" | "uncertain" | "invalid";
export type NormalizedPosition = {
  position: number;
  canonicalUrl: string | null;
  positionScope: PositionScope;
};
export type NormalizedScope = {
  keyword: string;
  projectId: string;
  rows: NormalizedPosition[];
};
export type UrlRegistryEntry = {
  canonicalUrl: string;
  hasPage: boolean;
  hasDomain: boolean;
  hasUncertain: boolean;
  requestingProjects: Set<string>;
  pairResults: Map<string, SyntheticUrlLookupEntryResult>;
};
export type PoolBucket =
  | "complete"
  | "authorityOnly"
  | "refdomainsOnly"
  | "mixedPartial"
  | "expired"
  | "invalid"
  | "miss";
export type UrlFinalClassification =
  | {
      kind: "pool";
      bucket: PoolBucket;
      representative: SyntheticUrlLookupEntryResult;
    }
  | { kind: "unauthorized" }
  | { kind: "separate_domain" }
  | { kind: "separate_uncertain" };

/** Status precedence when one URL has multiple (project, URL) pair results. */
const PAIR_STATUS_PRECEDENCE: readonly SyntheticUrlLookupStatus[] = [
  "complete_hit",
  "authority_only_hit",
  "refdomains_only_hit",
  "partial_hit",
  "domain_level_only",
  "uncertain_scope",
  "expired",
  "invalid_entry",
  "miss",
  "unauthorized_project",
];

const BUCKET_BY_STATUS: Record<string, PoolBucket> = {
  complete_hit: "complete",
  authority_only_hit: "authorityOnly",
  refdomains_only_hit: "refdomainsOnly",
  partial_hit: "mixedPartial",
  expired: "expired",
  invalid_entry: "invalid",
  miss: "miss",
};

export function pct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 100 * 100) / 100;
}

/**
 * Position-level scope classification: specific pages are page-level slots by
 * default; root URLs are page-level ONLY with an explicit
 * `exact_verified_homepage_url` attestation plus `endpointSupportsHomepagePageScope: true`
 * (otherwise uncertain scope); explicit domain/uncertain marks stay separate.
 */
export function classifyAuthorityBatchPositionScope(
  position: AuthorityBatchPosition,
): {
  scope: PositionScope;
  canonicalUrl: string | null;
} {
  const norm = canonicalizeSerpPilotUrl(position.url);
  if (
    !norm.valid ||
    !norm.canonicalUrl ||
    norm.urlKind === "missing_or_invalid"
  ) {
    return { scope: "invalid", canonicalUrl: null };
  }
  const declared = position.authorityScopeKind;
  if (norm.urlKind === "root_url") {
    const attested =
      declared === "exact_verified_homepage_url" &&
      position.endpointSupportsHomepagePageScope === true;
    return {
      scope: attested ? "page" : "uncertain",
      canonicalUrl: norm.canonicalUrl,
    };
  }
  if (declared === "domain_level_only")
    return { scope: "domain", canonicalUrl: norm.canonicalUrl };
  if (
    declared === "uncertain_or_mismatched_scope" ||
    declared === "exact_verified_homepage_url"
  ) {
    return { scope: "uncertain", canonicalUrl: norm.canonicalUrl };
  }
  return { scope: "page", canonicalUrl: norm.canonicalUrl };
}

export function normalizeScopes(
  scopes: readonly AuthorityBatchScope[],
): NormalizedScope[] {
  return scopes.map((scope) => ({
    keyword: scope.keyword,
    projectId: scope.projectId,
    rows: scope.positions.map((position) => {
      const { scope: positionScope, canonicalUrl } =
        classifyAuthorityBatchPositionScope(position);
      return { position: position.position, canonicalUrl, positionScope };
    }),
  }));
}

export function buildUrlRegistry(
  normalizedScopes: readonly NormalizedScope[],
): Map<string, UrlRegistryEntry> {
  const registry = new Map<string, UrlRegistryEntry>();
  for (const scope of normalizedScopes) {
    for (const row of scope.rows) {
      if (row.canonicalUrl === null) continue;
      let entry = registry.get(row.canonicalUrl);
      if (!entry) {
        entry = {
          canonicalUrl: row.canonicalUrl,
          hasPage: false,
          hasDomain: false,
          hasUncertain: false,
          requestingProjects: new Set(),
          pairResults: new Map(),
        };
        registry.set(row.canonicalUrl, entry);
      }
      if (row.positionScope === "page") {
        entry.hasPage = true;
        entry.requestingProjects.add(scope.projectId);
      } else if (row.positionScope === "domain") entry.hasDomain = true;
      else if (row.positionScope === "uncertain") entry.hasUncertain = true;
    }
  }
  return registry;
}

export async function resolvePairLookups(params: {
  storage: PlanSyntheticUrlAuthorityBatchesInput["storage"];
  organizationId: string;
  billingAccountKey: string;
  nowMs: number;
  registry: Map<string, UrlRegistryEntry>;
}): Promise<void> {
  const memo = new Map<string, SyntheticUrlLookupEntryResult>();
  for (const entry of params.registry.values()) {
    if (!entry.hasPage) continue;
    for (const projectId of entry.requestingProjects) {
      const memoKey = `${projectId}|${entry.canonicalUrl}`;
      let result = memo.get(memoKey);
      if (!result) {
        result = await lookupSyntheticUrlAuthorityEntry({
          storage: params.storage,
          organizationId: params.organizationId,
          billingAccountKey: params.billingAccountKey,
          projectId,
          canonicalUrl: entry.canonicalUrl,
          nowMs: params.nowMs,
        });
        memo.set(memoKey, result);
      }
      entry.pairResults.set(projectId, result);
    }
  }
}

function bestPairStatus(
  pairResults: ReadonlyMap<string, SyntheticUrlLookupEntryResult>,
): SyntheticUrlLookupStatus {
  const statuses = new Set<SyntheticUrlLookupStatus>();
  for (const result of pairResults.values()) statuses.add(result.status);
  const first = PAIR_STATUS_PRECEDENCE.find((status) => statuses.has(status));
  return first ?? "miss";
}

export function classifyUrl(entry: UrlRegistryEntry): UrlFinalClassification {
  if (!entry.hasPage) {
    if (entry.hasDomain) return { kind: "separate_domain" };
    return { kind: "separate_uncertain" };
  }
  const best = bestPairStatus(entry.pairResults);
  const bucket = BUCKET_BY_STATUS[best];
  if (bucket !== undefined) {
    const representative = [...entry.pairResults.values()].find(
      (result) => result.status === best,
    );
    if (representative !== undefined)
      return { kind: "pool", bucket, representative };
  }
  if (best === "domain_level_only") return { kind: "separate_domain" };
  if (best === "uncertain_scope") return { kind: "separate_uncertain" };
  return { kind: "unauthorized" };
}

export function positionClassification(
  row: NormalizedPosition,
  projectId: string,
  registry: ReadonlyMap<string, UrlRegistryEntry>,
): AuthorityBatchPlanScopeRow["positions"][number]["classification"] {
  if (row.positionScope === "invalid" || row.canonicalUrl === null)
    return "invalid_url";
  if (row.positionScope === "domain") return "domain_level";
  if (row.positionScope === "uncertain") return "uncertain_scope";
  const pair = registry.get(row.canonicalUrl)?.pairResults.get(projectId);
  if (
    !pair ||
    pair.status === "expired" ||
    pair.status === "invalid_entry" ||
    pair.status === "miss"
  ) {
    return "missing";
  }
  if (pair.status === "complete_hit") return "complete_hit";
  if (
    pair.status === "authority_only_hit" ||
    pair.status === "refdomains_only_hit" ||
    pair.status === "partial_hit"
  ) {
    return "partial_hit";
  }
  if (pair.status === "unauthorized_project") return "unauthorized_project";
  if (pair.status === "domain_level_only") return "domain_level";
  if (pair.status === "uncertain_scope") return "uncertain_scope";
  return "missing";
}

export function chunkTargets(sortedTargets: readonly string[]): string[][] {
  const batches: string[][] = [];
  for (
    let index = 0;
    index < sortedTargets.length;
    index += SERANKING_BACKLINKS_BATCH_MAX_TARGETS
  ) {
    batches.push(
      sortedTargets.slice(index, index + SERANKING_BACKLINKS_BATCH_MAX_TARGETS),
    );
  }
  return batches;
}
