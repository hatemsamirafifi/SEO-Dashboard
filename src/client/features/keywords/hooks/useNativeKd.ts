import { useCallback, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  calculateNativeKdFn,
  getRetainedNativeKdFn,
  previewNativeKdQuotaFn,
  purgeNativeKdFn,
} from "@/serverFunctions/nativeKd";
import type { NativeKdRetainedRecord } from "@/server/lib/keyword-difficulty/native-kd-governance";
import { normalizeNativeKdText } from "@/server/lib/keyword-difficulty/native-kd-v2-arabic";
import type {
  NativeKdKeywordOutcome,
  NativeKdQuotaEstimate,
} from "@/server/features/keywords/services/native-kd-calculation";

export type NativeKdMarketCode = 2818 | 2682;
export type NativeKdLangCode = "ar" | "en";

export function toNativeKdScopeKey(
  locationCode: number,
  languageCode: string,
  keyword: string,
): string {
  return `${locationCode}:${languageCode.toLowerCase()}:${normalizeNativeKdText(keyword)}`;
}

export function normalizeSupportedNativeKdMarket(
  locationCode?: number | null,
): NativeKdMarketCode {
  return locationCode === 2682 ? 2682 : 2818;
}

export function normalizeSupportedNativeKdLanguage(
  languageCode?: string | null,
): NativeKdLangCode {
  return languageCode?.toLowerCase() === "en" ? "en" : "ar";
}

export function useNativeKd({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => ["native-kd-retained", projectId] as const,
    [projectId],
  );

  // Read-only fetch of already-retained governed records; never triggers live Serper/crawl calls.
  const retainedQuery = useQuery({
    queryKey,
    queryFn: () => getRetainedNativeKdFn({ data: { projectId } }),
    enabled: Boolean(projectId),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const recordMap = useMemo(() => {
    const map = new Map<string, NativeKdRetainedRecord>();
    for (const record of retainedQuery.data ?? []) {
      map.set(
        toNativeKdScopeKey(
          record.locationCode,
          record.languageCode,
          record.keyword,
        ),
        record,
      );
    }
    return map;
  }, [retainedQuery.data]);

  const getRecordFor = useCallback(
    (
      keyword: string,
      locationCode?: number | null,
      languageCode?: string | null,
    ): NativeKdRetainedRecord | null => {
      const mkt = normalizeSupportedNativeKdMarket(locationCode);
      const lang = normalizeSupportedNativeKdLanguage(languageCode);
      return recordMap.get(toNativeKdScopeKey(mkt, lang, keyword)) ?? null;
    },
    [recordMap],
  );

  const previewMutation = useMutation<
    NativeKdQuotaEstimate,
    Error,
    {
      locationCode: NativeKdMarketCode;
      languageCode: NativeKdLangCode;
      items: Array<{
        keyword: string;
        declaredIntent?: "informational" | "commercial" | "transactional";
      }>;
      forceRefresh?: boolean;
    }
  >({
    mutationFn: (vars) =>
      previewNativeKdQuotaFn({
        data: {
          projectId,
          locationCode: vars.locationCode,
          languageCode: vars.languageCode,
          items: vars.items,
          forceRefresh: vars.forceRefresh ?? false,
        },
      }),
  });

  const calculateMutation = useMutation<
    {
      estimate: NativeKdQuotaEstimate;
      outcomes: NativeKdKeywordOutcome[];
      crawlerRequestsUsed: number;
    },
    Error,
    {
      locationCode: NativeKdMarketCode;
      languageCode: NativeKdLangCode;
      items: Array<{
        keyword: string;
        declaredIntent?: "informational" | "commercial" | "transactional";
      }>;
      forceRefresh?: boolean;
      confirmQuotaSpend: boolean;
    }
  >({
    mutationFn: (vars) =>
      calculateNativeKdFn({
        data: {
          projectId,
          locationCode: vars.locationCode,
          languageCode: vars.languageCode,
          items: vars.items,
          forceRefresh: vars.forceRefresh ?? false,
          confirmQuotaSpend: vars.confirmQuotaSpend,
        },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({
        queryKey: ["experimental-competition-preview", projectId],
      });
    },
  });

  const purgeMutation = useMutation<
    { purgedCount: number },
    Error,
    {
      keyword?: string;
      locationCode?: NativeKdMarketCode;
      languageCode?: NativeKdLangCode;
    }
  >({
    mutationFn: (vars) =>
      purgeNativeKdFn({
        data: {
          projectId,
          keyword: vars.keyword,
          locationCode: vars.locationCode,
          languageCode: vars.languageCode,
        },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({
        queryKey: ["experimental-competition-preview", projectId],
      });
    },
  });

  return {
    records: retainedQuery.data ?? [],
    isLoading: retainedQuery.isLoading,
    getRecordFor,
    previewQuota: previewMutation.mutateAsync,
    previewState: previewMutation,
    calculateBatch: calculateMutation.mutateAsync,
    calculateState: calculateMutation,
    purgeRecord: purgeMutation.mutateAsync,
    purgeState: purgeMutation,
  };
}
