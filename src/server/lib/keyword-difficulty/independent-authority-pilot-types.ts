/**
 * Shared types and SERP URL canonicalizer for independent URL-authority pilot
 * preparation (`independent-authority-pilot.ts`).
 */
import type { SerpUrlKind } from "./url-normalizer";
import {
  normalizeUrlEvidenceKey,
  type NormalizedUrlEvidence,
} from "./url-normalizer";

const EPHEMERAL_TRACKING_PARAMS = new Set(["srsltid", "gclid", "fbclid"]);

function isEphemeralTrackingParam(key: string): boolean {
  return (
    EPHEMERAL_TRACKING_PARAMS.has(key.toLowerCase()) ||
    key.toLowerCase().startsWith("utm_")
  );
}

/** Strips only ephemeral tracking query params, leaving all else untouched. */
function stripEphemeralTrackingParams(raw: string): string {
  const questionIndex = raw.indexOf("?");
  if (questionIndex === -1) return raw;
  const afterQuestion = raw.slice(questionIndex + 1);
  const hashIndex = afterQuestion.indexOf("#");
  const query =
    hashIndex === -1 ? afterQuestion : afterQuestion.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? "" : afterQuestion.slice(hashIndex);
  let parsedQuery: URLSearchParams;
  try {
    parsedQuery = new URLSearchParams(query);
  } catch {
    return raw;
  }
  if (!Array.from(parsedQuery.keys()).some(isEphemeralTrackingParam))
    return raw;
  for (const key of Array.from(parsedQuery.keys())) {
    if (isEphemeralTrackingParam(key)) parsedQuery.delete(key);
  }
  return `${raw.slice(0, questionIndex + 1)}${parsedQuery.toString()}${fragment}`;
}

/**
 * Canonicalizes a cached SERP pilot URL: ephemeral tracking params
 * (`srsltid`, `gclid`, `fbclid`, `utm_*`) are stripped before delegating to
 * `normalizeUrlEvidenceKey`, so SERP snapshots of the same target that differ
 * only by tracking dust collapse onto one canonical URL. Functional query
 * params (e.g. `?page=2`) and `www.` host labels are preserved; the result
 * carries the `urlKind` classification — only
 * `urlKind === "specific_page_url"` is eligible for authority batching.
 */
export function canonicalizeSerpPilotUrl(
  rawUrl: string | null | undefined,
): NormalizedUrlEvidence {
  const raw = typeof rawUrl === "string" ? rawUrl.trim() : "";
  return normalizeUrlEvidenceKey(stripEphemeralTrackingParams(raw));
}

export type SerpPilotScopeInput = {
  organizationId: string;
  projectId: string;
  projectName: string;
  keyword: string;
  locationCode: number;
  languageCode: string;
  device: string;
  runId: string;
  observedAt: string;
  rows: Array<{ position: number; url: string }>;
};

/** One manifest row per SERP position (urlKind from `./url-normalizer`). */
export type PilotManifestEntry = {
  position: number;
  rawUrl: string;
  canonicalUrl: string | null;
  urlKind: SerpUrlKind;
};

export type PilotManifestScope = SerpPilotScopeInput & {
  entries: PilotManifestEntry[];
  specificPageUrls: string[];
};

/** Whole-scope manifest for the coherent offline pilot cohort. */
export type CoherentOfflinePilotManifest = {
  generatedAt: string;
  egyptLocationCode: 2818;
  ksaLocationCode: 2682;
  inputScopeCount: number;
  scopes: PilotManifestScope[];
  /** All SERP rows across selected scopes (never truncated mid-SERP). */
  rawPositionCount: number;
  /** Raw rows whose canonical URL qualified as a specific-page batch target. */
  rawSpecificPageRowCount: number;
  /** Deduplicated specific-page URLs feeding the pilot batch (<= 100). */
  batchTargetUrls: string[];
  uniqueSpecificUrlCount: number;
  skippedRootUrlCount: number;
  skippedInvalidUrlCount: number;
  oldestObservedAt: string | null;
  newestObservedAt: string | null;
  minAgeDays: number | null;
  maxAgeDays: number | null;
  isHistoricalNonContemporaneous: true;
  selectionComplete: boolean;
  warnings: string[];
};

export type SelectPilotManifestInput = {
  scopes: SerpPilotScopeInput[];
  egyptScopeCount?: number;
  ksaScopeCount?: number;
  maxUniqueSpecificUrls?: number;
  evaluatedAt?: Date;
};

export function compareDeterministic(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
