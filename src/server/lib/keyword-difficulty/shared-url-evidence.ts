import { normalizeUrlEvidenceKey } from "./url-normalizer";

export type ScopedAuthorityObservation = {
  organizationId: string;
  keyword: string;
  rank: number;
  url: string | null | undefined;
  /**
   * `url` = verified URL-level authority; `domain` = explicit domain-level
   * record; `domain_or_uncertain_scope` = host-root URL whose metrics describe
   * the domain or an uncertain scope (Phase 2C Part 2). Both non-`url` scopes
   * are counted as domain-level and never merged into URL-level evidence.
   */
  authorityScope: "url" | "domain" | "domain_or_uncertain_scope";
  pa?: number | null;
  da?: number | null;
  lps?: number | null;
  refDomains?: number | null;
  observedAt: string;
  expiresAt?: string | null;
};

export type ResolvedSharedUrlEntry = {
  canonicalUrl: string;
  authorityScope: "url";
  observations: Array<{
    keyword: string;
    rank: number;
    pa: number | null;
    da: number | null;
    lps: number | null;
    refDomains: number | null;
    observedAt: string;
  }>;
  hasConflict: boolean;
  conflictFields: string[];
};

export type SharedUrlResolutionResult = {
  organizationId: string;
  resolvedByUrl: Map<string, ResolvedSharedUrlEntry>;
  skippedExpiredCount: number;
  skippedWrongOrgCount: number;
  skippedDomainLevelCount: number;
  skippedInvalidUrlCount: number;
  duplicatePositionSkippedCount: number;
  /** Root URLs skipped under `requireSpecificPageUrl` (0 when the flag is off). */
  skippedRootUrlCount: number;
};

function isFiniteNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isObservationExpired(
  obs: ScopedAuthorityObservation,
  nowMs: number,
  maxAgeDays: number,
): boolean {
  if (obs.expiresAt) {
    const expMs = Date.parse(obs.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) return true;
  }
  const obsMs = Date.parse(obs.observedAt);
  if (!Number.isFinite(obsMs)) return true;
  return nowMs - obsMs > maxAgeDays * 86_400_000;
}

function detectConflictFields(
  observations: ResolvedSharedUrlEntry["observations"],
): string[] {
  if (observations.length < 2) return [];
  const fields: Array<"pa" | "da" | "lps" | "refDomains"> = [
    "pa",
    "da",
    "lps",
    "refDomains",
  ];
  const conflicts: string[] = [];
  for (const field of fields) {
    const distinct = new Set<number>();
    for (const obs of observations) {
      if (isFiniteNum(obs[field])) distinct.add(obs[field]);
    }
    if (distinct.size > 1) conflicts.push(field);
  }
  return conflicts;
}

/**
 * Pure, strictly-scoped offline URL-level authority resolver.
 * Never merges domain-level records into URL-level records, enforces organization
 * isolation and freshness bounds, deduplicates duplicate SERP positions, and
 * surfaces conflicting authority values explicitly instead of overwriting.
 */
export function resolveSharedUrlAuthorityEvidence(input: {
  organizationId: string;
  observations: ScopedAuthorityObservation[];
  now?: Date;
  maxAgeDays?: number;
  /**
   * When true, observations pointing at host-root URLs (no path and no query)
   * are skipped into `skippedRootUrlCount` instead of being treated as
   * specific-page authority. Defaults to false so callers that deliberately
   * resolve root URLs keep their existing behavior.
   */
  requireSpecificPageUrl?: boolean;
}): SharedUrlResolutionResult {
  const nowMs = (input.now ?? new Date()).getTime();
  const maxAgeDays = input.maxAgeDays ?? 30;
  const resolvedByUrl = new Map<string, ResolvedSharedUrlEntry>();
  const seenKeywordUrl = new Set<string>();

  let skippedExpiredCount = 0;
  let skippedWrongOrgCount = 0;
  let skippedDomainLevelCount = 0;
  let skippedInvalidUrlCount = 0;
  let skippedRootUrlCount = 0;
  let duplicatePositionSkippedCount = 0;

  for (const obs of input.observations) {
    if (obs.organizationId !== input.organizationId) {
      skippedWrongOrgCount += 1;
      continue;
    }
    if (obs.authorityScope !== "url") {
      // "domain" and "domain_or_uncertain_scope" records never merge into
      // URL-level evidence.
      skippedDomainLevelCount += 1;
      continue;
    }
    const norm = normalizeUrlEvidenceKey(obs.url);
    if (!norm.valid || !norm.canonicalUrl) {
      skippedInvalidUrlCount += 1;
      continue;
    }
    if (input.requireSpecificPageUrl && norm.isRootUrl && !norm.search) {
      skippedRootUrlCount += 1;
      continue;
    }
    if (isObservationExpired(obs, nowMs, maxAgeDays)) {
      skippedExpiredCount += 1;
      continue;
    }

    const dedupeKey = `${obs.keyword.trim().toLowerCase()}|${norm.canonicalUrl}`;
    if (seenKeywordUrl.has(dedupeKey)) {
      duplicatePositionSkippedCount += 1;
      continue;
    }
    seenKeywordUrl.add(dedupeKey);

    const record = {
      keyword: obs.keyword,
      rank: obs.rank,
      pa: isFiniteNum(obs.pa) ? obs.pa : null,
      da: isFiniteNum(obs.da) ? obs.da : null,
      lps: isFiniteNum(obs.lps) ? obs.lps : null,
      refDomains: isFiniteNum(obs.refDomains) ? obs.refDomains : null,
      observedAt: obs.observedAt,
    };

    const existing = resolvedByUrl.get(norm.canonicalUrl);
    if (!existing) {
      resolvedByUrl.set(norm.canonicalUrl, {
        canonicalUrl: norm.canonicalUrl,
        authorityScope: "url",
        observations: [record],
        hasConflict: false,
        conflictFields: [],
      });
    } else {
      existing.observations.push(record);
      const conflictFields = detectConflictFields(existing.observations);
      existing.conflictFields = conflictFields;
      existing.hasConflict = conflictFields.length > 0;
    }
  }

  return {
    organizationId: input.organizationId,
    resolvedByUrl,
    skippedExpiredCount,
    skippedWrongOrgCount,
    skippedDomainLevelCount,
    skippedInvalidUrlCount,
    skippedRootUrlCount,
    duplicatePositionSkippedCount,
  };
}
