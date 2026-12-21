/**
 * Phase 3B Part 1 — Independent URL-authority offline pilot preparation.
 *
 * Pure, offline functions shared by the pilot preparation script and tests:
 *
 * - `canonicalizeSerpPilotUrl`: strips ephemeral tracking query params
 *   (`srsltid`, `gclid`, `fbclid`, `utm_*`) while preserving scheme, host,
 *   path, and functional query params, then delegates to
 *   `normalizeUrlEvidenceKey`.
 * - `selectCoherentOfflinePilotManifest`: selects a coherent 20-scope cohort
 *   (18 Egypt + 2 Saudi Arabia) whose union of unique specific-page URLs
 *   stays within the batch cap, never truncating a keyword's SERP URL list.
 * - `buildIndependentAuthorityPilotBudget`: bounded credit budget
 *   (<= 100 unique URLs, <= 1200 SE Ranking credits, 3 HTTP requests).
 * - `parseAndMergeIndependentAuthorityPilotBatch`: parses raw upstream
 *   payloads with the corrected backlinks schemas and merges them into
 *   per-URL authority records with strict provenance and Engine C blocked.
 *
 * Engine C (`engine_c_independent_openseo_kd`) stays `inactive_blocked` with
 * `numericKd: null`: this module only prepares pilot evidence, it never
 * produces numeric keyword difficulty.
 */

import {
  buildIndependentAuthorityPilotBudget,
  parseAndMergeIndependentAuthorityPilotBatch,
  type IndependentAuthorityPilotBudget,
  type ParseAndMergePilotBatchInput,
  type PilotBatchMergeResult,
  type PilotBatchProvenance,
  type PilotUrlAuthorityRecord,
} from "./independent-authority-pilot-batch";
import {
  canonicalizeSerpPilotUrl,
  compareDeterministic,
  type CoherentOfflinePilotManifest,
  type PilotManifestEntry,
  type PilotManifestScope,
  type SelectPilotManifestInput,
  type SerpPilotScopeInput,
} from "./independent-authority-pilot-types";

export {
  buildIndependentAuthorityPilotBudget,
  canonicalizeSerpPilotUrl,
  parseAndMergeIndependentAuthorityPilotBatch,
  type CoherentOfflinePilotManifest,
  type IndependentAuthorityPilotBudget,
  type ParseAndMergePilotBatchInput,
  type PilotBatchMergeResult,
  type PilotBatchProvenance,
  type PilotManifestEntry,
  type PilotManifestScope,
  type PilotUrlAuthorityRecord,
  type SelectPilotManifestInput,
  type SerpPilotScopeInput,
};

const MS_PER_DAY = 86_400_000;
const EGYPT_LOCATION_CODE = 2818 as const;
const KSA_LOCATION_CODE = 2682 as const;

const NON_CONTEMPORANEOUS_EVIDENCE_WARNING =
  "HISTORICAL / NON-CONTEMPORANEOUS EVIDENCE: cached Serper SERP snapshots are combined with current backlink measurements in this pilot. Historical SERP positions measured against backlink data collected NOW are NOT contemporaneous evidence and cannot be used to validate ranking causality.";

function compareScopes(a: SerpPilotScopeInput, b: SerpPilotScopeInput): number {
  for (const key of ["keyword", "projectId", "runId"] as const) {
    if (a[key] !== b[key]) return compareDeterministic(a[key], b[key]);
  }
  return 0;
}

function buildManifestScope(scope: SerpPilotScopeInput): PilotManifestScope {
  const seen = new Set<string>();
  const entries: PilotManifestEntry[] = scope.rows.map((row) => {
    const normalized = canonicalizeSerpPilotUrl(row.url);
    return {
      position: row.position,
      rawUrl: row.url,
      canonicalUrl: normalized.valid ? normalized.canonicalUrl : null,
      urlKind: normalized.urlKind,
    };
  });
  const specificPageUrls: string[] = [];
  for (const entry of entries) {
    if (entry.urlKind !== "specific_page_url") continue;
    if (!entry.canonicalUrl || seen.has(entry.canonicalUrl)) continue;
    seen.add(entry.canonicalUrl);
    specificPageUrls.push(entry.canonicalUrl);
  }
  return { ...scope, entries, specificPageUrls };
}

type CohortGrowthContext = {
  selectedScopes: PilotManifestScope[];
  union: Set<string>;
  projectScopeCount: Map<string, number>;
};

type CohortBestScope = {
  scope: PilotManifestScope;
  gain: number;
  projectCount: number;
};

/**
 * Greedy tightest-cohort growth: repeatedly picks the untouched Egypt scope
 * with the smallest marginal specific-page-URL gain (deterministic
 * tie-breaks: weaker-represented projects first, then keyword/project/run
 * order), never exceeding the URL cap. Returns false when the planned
 * cohort could not be fully filled within the cap.
 */
function growTightestCohort(
  egyptCandidates: SerpPilotScopeInput[],
  context: CohortGrowthContext,
  plannedScopeCount: number,
  maxUniqueSpecificUrls: number,
): { selectionComplete: boolean } {
  while (context.selectedScopes.length < plannedScopeCount) {
    let best: CohortBestScope | null = null;
    for (const candidate of egyptCandidates) {
      const manifest = buildManifestScope(candidate);
      const gain = manifest.specificPageUrls.filter(
        (u) => !context.union.has(u),
      ).length;
      if (context.union.size + gain > maxUniqueSpecificUrls) continue;
      const projectCount =
        context.projectScopeCount.get(candidate.projectId) ?? 0;
      if (
        best === null ||
        gain < best.gain ||
        (gain === best.gain && projectCount < best.projectCount) ||
        (gain === best.gain &&
          projectCount === best.projectCount &&
          compareScopes(candidate, best.scope) < 0)
      ) {
        best = { scope: manifest, gain, projectCount };
      }
    }
    if (best === null) return { selectionComplete: false };
    context.selectedScopes.push(best.scope);
    for (const url of best.scope.specificPageUrls) context.union.add(url);
    const projectId = best.scope.projectId;
    context.projectScopeCount.set(
      projectId,
      (context.projectScopeCount.get(projectId) ?? 0) + 1,
    );
    const bestIndex = egyptCandidates.findIndex(
      (s) => compareScopes(s, best.scope) === 0,
    );
    if (bestIndex >= 0) egyptCandidates.splice(bestIndex, 1);
  }
  return { selectionComplete: true };
}

/**
 * Selects a coherent offline pilot manifest from cached Serper keyword
 * scopes: all available KSA (2682) scopes up to `ksaScopeCount` plus
 * `egyptScopeCount` Egypt (2818) scopes whose union of unique specific-page
 * URLs stays within `maxUniqueSpecificUrls`. A keyword's SERP URL list is
 * NEVER truncated — a scope is selected whole or not at all.
 */
export function selectCoherentOfflinePilotManifest(
  input: SelectPilotManifestInput,
): CoherentOfflinePilotManifest {
  const egyptScopeCount = input.egyptScopeCount ?? 18;
  const ksaScopeCount = input.ksaScopeCount ?? 2;
  const maxUniqueSpecificUrls = input.maxUniqueSpecificUrls ?? 100;
  const evaluatedAt = input.evaluatedAt ?? new Date();

  // Deduplicate identical scope inputs so repeated runs never double-count.
  const scopeByIdentity = new Map<string, SerpPilotScopeInput>();
  for (const scope of input.scopes) {
    const identity = `${scope.organizationId}|${scope.locationCode}|${scope.languageCode}|${scope.device}|${scope.keyword}|${scope.runId}`;
    if (!scopeByIdentity.has(identity)) scopeByIdentity.set(identity, scope);
  }

  const ksaScopes = [...scopeByIdentity.values()]
    .filter((scope) => scope.locationCode === KSA_LOCATION_CODE)
    .toSorted(compareScopes)
    .slice(0, ksaScopeCount);
  const ksaIdentities = new Set(
    ksaScopes.map((s) => `${s.locationCode}|${s.keyword}|${s.device}`),
  );
  const egyptCandidates = [...scopeByIdentity.values()]
    .filter(
      (scope) =>
        scope.locationCode === EGYPT_LOCATION_CODE &&
        !ksaIdentities.has(
          `${scope.locationCode}|${scope.keyword}|${scope.device}`,
        ),
    )
    .toSorted(compareScopes);

  const selectedScopes = ksaScopes.map(buildManifestScope);
  const union = new Set<string>(
    selectedScopes.flatMap((s) => s.specificPageUrls),
  );
  const projectScopeCount = new Map<string, number>();
  for (const scope of selectedScopes) {
    projectScopeCount.set(
      scope.projectId,
      (projectScopeCount.get(scope.projectId) ?? 0) + 1,
    );
  }
  const growth = growTightestCohort(
    egyptCandidates,
    { selectedScopes, union, projectScopeCount },
    ksaScopeCount + egyptScopeCount,
    maxUniqueSpecificUrls,
  );

  let rawPositionCount = 0;
  let rawSpecificPageRowCount = 0;
  let skippedRootUrlCount = 0;
  let skippedInvalidUrlCount = 0;
  for (const scope of selectedScopes) {
    rawPositionCount += scope.entries.length;
    rawSpecificPageRowCount += scope.specificPageUrls.length;
    for (const entry of scope.entries) {
      if (entry.urlKind === "root_url") skippedRootUrlCount += 1;
      else if (entry.urlKind === "missing_or_invalid")
        skippedInvalidUrlCount += 1;
    }
  }

  const batchTargetUrls = [...union].toSorted(compareDeterministic);
  if (batchTargetUrls.length > maxUniqueSpecificUrls) {
    // Defensive: growTightestCohort already guarantees this, but fail closed.
    throw new Error(
      `Pilot manifest selection produced ${batchTargetUrls.length} unique specific-page URLs, exceeding the ${maxUniqueSpecificUrls} URL budget.`,
    );
  }

  const observedAtValues = selectedScopes
    .map((scope) => scope.observedAt)
    .filter((value) => Number.isFinite(Date.parse(value)))
    .toSorted(compareDeterministic);
  const ageDays = observedAtValues.map((observed) =>
    Math.max(
      0,
      Math.round((evaluatedAt.getTime() - Date.parse(observed)) / MS_PER_DAY),
    ),
  );

  const warnings = [NON_CONTEMPORANEOUS_EVIDENCE_WARNING];
  if (!growth.selectionComplete) {
    warnings.push(
      `URL budget of ${maxUniqueSpecificUrls} unique specific-page URLs limited the coherent cohort to ${selectedScopes.length} of ${ksaScopeCount + egyptScopeCount} planned scopes; no scope was truncated.`,
    );
  }

  return {
    generatedAt: evaluatedAt.toISOString(),
    egyptLocationCode: EGYPT_LOCATION_CODE,
    ksaLocationCode: KSA_LOCATION_CODE,
    inputScopeCount: input.scopes.length,
    scopes: selectedScopes,
    rawPositionCount,
    rawSpecificPageRowCount,
    batchTargetUrls,
    uniqueSpecificUrlCount: batchTargetUrls.length,
    skippedRootUrlCount,
    skippedInvalidUrlCount,
    oldestObservedAt: observedAtValues[0] ?? null,
    newestObservedAt: observedAtValues[observedAtValues.length - 1] ?? null,
    minAgeDays: ageDays.length > 0 ? Math.min(...ageDays) : null,
    maxAgeDays: ageDays.length > 0 ? Math.max(...ageDays) : null,
    isHistoricalNonContemporaneous: true,
    selectionComplete: growth.selectionComplete,
    warnings,
  };
}
