import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getKeywordSavedAndTrackedStatusFn } from "@/serverFunctions/keywords";
import type {
  KeywordSavedStatus,
  KeywordSavedAndTrackedStatusResult,
  KeywordTrackedStatus,
  TrackedDevice,
} from "@/server/features/keywords/services/research/saved-tracked-status";

export const KEYWORD_SAVED_TRACKED_STATUS_KEY = "keywordSavedTrackedStatus";

/** Schema allows at most 500 keywords per status check (bounded read). */
export const SAVED_TRACKED_STATUS_MAX_KEYWORDS = 500;

/** Dedupe + cap the requested keywords (first spelling kept per group). */
export function boundStatusKeywords(keywords: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const keyword of keywords) {
    const key = statusKeywordKey(keyword);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(keyword);
    if (unique.length >= SAVED_TRACKED_STATUS_MAX_KEYWORDS) break;
  }
  return unique;
}

/**
 * Keyword text key matching the server normalization used by `saveKeywords`
 * (`normalizeKeyword`: trim + lowercase) and rank-tracking `addKeywords` —
 * deliberately NOT Arabic-alef-collapsing so distinct spelling variants
 * (e.g. إنشاء vs انشاء) stay separate statuses.
 */
export function statusKeywordKey(keyword: string): string {
  return keyword.trim().toLowerCase();
}

export type { KeywordSavedStatus, KeywordTrackedStatus, TrackedDevice };

export type KeywordStatusMaps = {
  savedStatusByKeyword: Map<string, KeywordSavedStatus>;
  trackedStatusByKeyword: Map<string, KeywordTrackedStatus>;
};

export function buildKeywordStatusMaps(
  result: KeywordSavedAndTrackedStatusResult | undefined,
): KeywordStatusMaps {
  const savedStatusByKeyword = new Map<string, KeywordSavedStatus>();
  const trackedStatusByKeyword = new Map<string, KeywordTrackedStatus>();
  // Defensive Array.isArray guard: never trust the transport shape blindly.
  const entries = result && Array.isArray(result.entries) ? result.entries : [];
  for (const entry of entries) {
    if (!entry?.normalizedKeyword) continue;
    savedStatusByKeyword.set(entry.normalizedKeyword, entry.saved);
    trackedStatusByKeyword.set(entry.normalizedKeyword, entry.tracked);
  }
  return { savedStatusByKeyword, trackedStatusByKeyword };
}

/** "Desktop", "Mobile", or "Desktop + Mobile" for a device-coverage union. */
export function trackedDeviceScopeLabel(
  devices: readonly TrackedDevice[] | undefined,
): string {
  if (!devices || devices.length === 0) return "";
  const hasDesktop = devices.includes("desktop");
  const hasMobile = devices.includes("mobile");
  if (hasDesktop && hasMobile) return "Desktop + Mobile";
  if (hasDesktop) return "Desktop";
  return "Mobile";
}

export function savedTrackedStatusQueryKey(params: {
  projectId: string;
  locationCode: number;
  languageCode: string;
  candidatesKey: string;
}) {
  return [
    KEYWORD_SAVED_TRACKED_STATUS_KEY,
    params.projectId,
    params.locationCode,
    params.languageCode.trim().toLowerCase(),
    params.candidatesKey,
  ];
}

export function useInvalidateKeywordSavedTrackedStatus() {
  const queryClient = useQueryClient();
  return useCallback(
    (projectId: string) =>
      queryClient.invalidateQueries({
        // Prefix match: refresh every (market, candidates) variant for this
        // project after a Save / Add to Rank Tracking mutation.
        queryKey: ["keywordSavedTrackedStatus", projectId],
      }),
    [queryClient],
  );
}

/**
 * Read-only saved/tracked status for the unified research table (0 credits).
 * Returns normalized-key maps for badge lookups; `undefined` entries mean
 * "unknown" (status still loading or keyword beyond the 500 bound).
 */
export function useKeywordSavedTrackedStatus(params: {
  projectId: string;
  locationCode: number;
  languageCode: string;
  keywords: readonly string[];
  enabled?: boolean;
}) {
  const {
    projectId,
    locationCode,
    languageCode,
    keywords,
    enabled = true,
  } = params;
  const normalizedLanguage = languageCode.trim().toLowerCase();

  const boundedKeywords = useMemo(
    () => boundStatusKeywords(keywords),
    [keywords],
  );

  const candidatesKey = boundedKeywords.map(statusKeywordKey).join("\u0000");

  const query = useQuery({
    queryKey: savedTrackedStatusQueryKey({
      projectId,
      locationCode,
      languageCode: normalizedLanguage,
      candidatesKey,
    }),
    queryFn: () =>
      getKeywordSavedAndTrackedStatusFn({
        data: {
          projectId,
          keywords: boundedKeywords,
          locationCode,
          languageCode: normalizedLanguage,
        },
      }),
    enabled: enabled && boundedKeywords.length > 0,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const maps = useMemo(() => buildKeywordStatusMaps(query.data), [query.data]);

  return {
    ...maps,
    isLoading: query.isPending,
    isError: query.isError,
    refetch: query.refetch,
  };
}
