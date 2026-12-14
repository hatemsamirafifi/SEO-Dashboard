/* eslint-disable eslint/max-lines */
import { useEffect, useState } from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FlaskConical,
  Info,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import type { NativeKdRetainedRecord } from "@/server/lib/keyword-difficulty/native-kd-governance";
import { ExportToSheetsButton } from "@/client/components/table/ExportToSheetsButton";
import { LOCATIONS } from "@/client/features/keywords/locations";
import type { SerpResultItem } from "@/types/keywords";
import { toSerpFeatureBlocks } from "@/server/features/serp/featurePresentation";
import type { SerpFeatureSet } from "@/server/features/serp/types";
import { SerpFeatureBlocks } from "./SerpFeatureBlocks";
import type { MangoolsKdCalculationResult } from "@/server/lib/mangools/types";
import { getMangoolsDifficultyMeta } from "@/server/lib/mangools/difficulty";
import { analyzeCachedKeywordCompetitionFn } from "@/serverFunctions/keywords";
import type { CachedCompetitionResult } from "@/server/features/keywords/services/research/cached-competition";
import { getKdSourceLabel } from "@/shared/kd-provenance";
import { normalizeUrlEvidenceKey } from "@/server/lib/keyword-difficulty/url-normalizer";
import type { MangoolsCompetitorMetric } from "@/server/lib/mangools/types";
import {
  SerpResultCards,
  type SerpResultCardRow,
} from "@/client/features/serp/SerpResultCards";
import {
  estimateOprSerpQuota,
  OpenPageRankSerpBanner,
  OpenPageRankSerpRowBadge,
} from "./OpenPageRankSerpPanel";
import {
  enrichSerpOpenPageRankFn,
  type OpenPageRankBulkEnrichmentResult,
} from "@/serverFunctions/openPageRank";
import type { OpenPageRankDomainMetric } from "@/server/lib/openpagerank/types";
import { getStandardErrorMessage } from "@/client/lib/error-messages";

const sessionOprResults = new Map<string, OpenPageRankBulkEnrichmentResult>();
const sessionOprListeners = new Set<
  (key: string, val: OpenPageRankBulkEnrichmentResult | null) => void
>();

function buildOprSessionKey(
  projectId: string | null | undefined,
  keyword: string | null | undefined,
  locationCode: number | null | undefined,
  languageCode: string | null | undefined,
): string | null {
  if (!projectId || !keyword) return null;
  return `${projectId}::${keyword}::${locationCode ?? ""}::${languageCode ?? ""}`;
}

function useOpenPageRankSerpSession(input: {
  projectId?: string | null;
  keyword?: string | null;
  locationCode?: number | null;
  languageCode?: string | null;
  items: SerpResultItem[];
}) {
  const { projectId, keyword, locationCode, languageCode, items } = input;
  const sessionKey = buildOprSessionKey(
    projectId,
    keyword,
    locationCode,
    languageCode,
  );
  const [oprLoading, setOprLoading] = useState(false);
  const [oprError, setOprError] = useState<string | null>(null);
  const [oprResult, setOprResult] =
    useState<OpenPageRankBulkEnrichmentResult | null>(() =>
      sessionKey ? (sessionOprResults.get(sessionKey) ?? null) : null,
    );

  useEffect(() => {
    setOprLoading(false);
    setOprError(null);
    setOprResult(
      sessionKey ? (sessionOprResults.get(sessionKey) ?? null) : null,
    );
  }, [sessionKey]);

  useEffect(() => {
    const onSync = (
      changedKey: string,
      val: OpenPageRankBulkEnrichmentResult | null,
    ) => {
      if (sessionKey && changedKey === sessionKey) setOprResult(val);
    };
    sessionOprListeners.add(onSync);
    return () => {
      sessionOprListeners.delete(onSync);
    };
  }, [sessionKey]);

  const handleFetchOprAuthority = async () => {
    if (!projectId || oprLoading || items.length === 0) return;
    setOprLoading(true);
    setOprError(null);
    try {
      const targets = items
        .map((item) => item.url || item.domain)
        .filter(Boolean);
      const response = await enrichSerpOpenPageRankFn({
        data: { projectId, targets },
      });
      if (sessionKey) {
        sessionOprResults.set(sessionKey, response);
        for (const listener of sessionOprListeners)
          listener(sessionKey, response);
      } else {
        setOprResult(response);
      }
    } catch (err) {
      setOprError(getStandardErrorMessage(err));
    } finally {
      setOprLoading(false);
    }
  };

  const oprByUrlOrDomain = new Map<string, OpenPageRankDomainMetric>();
  if (oprResult) {
    for (const entry of oprResult.items) {
      oprByUrlOrDomain.set(entry.requestedInput, entry);
      if (entry.normalizedHost)
        oprByUrlOrDomain.set(entry.normalizedHost, entry);
      if (entry.registeredDomain)
        oprByUrlOrDomain.set(entry.registeredDomain, entry);
    }
  }
  const findOprMetric = (
    item: SerpResultItem,
  ): OpenPageRankDomainMetric | null =>
    oprByUrlOrDomain.get(item.url) ??
    oprByUrlOrDomain.get(item.domain) ??
    oprByUrlOrDomain.get(
      item.domain
        .trim()
        .toLowerCase()
        .replace(/^www\./u, ""),
    ) ??
    null;
  const oprEstimate = estimateOprSerpQuota(
    items.map((item) => item.url || item.domain),
  );
  const oprPanel =
    projectId && items.length > 0 ? (
      <OpenPageRankSerpBanner
        urlCount={items.length}
        estimatedQuota={oprEstimate.estimatedQuota}
        loading={oprLoading}
        error={oprError}
        result={oprResult}
        disabled={!projectId}
        onFetch={handleFetchOprAuthority}
      />
    ) : null;

  return { oprPanel, findOprMetric };
}

function formatSerpProviderLabel(provider?: string | null): string | null {
  if (!provider) return null;
  switch (provider.toLowerCase()) {
    case "mangools":
      return "Mangools";
    case "serper":
      return "Serper.dev";
    case "zenserp":
      return "Zenserp";
    case "dataforseo":
      return "DataForSEO";
    case "internal":
      return "Stored Snapshot";
    case "cache":
      return "Cached";
    default:
      return provider;
  }
}

/** A cached metadata value is only "available" when non-empty in any shape. */
function hasMeaningfulSearchIntent(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === "object") {
    return Object.keys(value).length > 0;
  }
  return false;
}

function formatSearchIntentText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.join(", ");
  if (value !== null && typeof value === "object") {
    return Object.keys(value).join(", ");
  }
  return "";
}

/**
 * Per-row URL diagnostics for the cached Mangools strength panel. Pure and
 * synchronous — relies on the shared `normalizeUrlEvidenceKey` normalizer so
 * client behavior matches the server evidence scopes exactly. Missing URLs,
 * host-root URLs, and duplicate returns are labeled explicitly; a concise
 * coverage/domain summary line is produced when partial evidence is present.
 */
type SerpUrlRowDiagnostic = {
  missingUrl: boolean;
  rootUrl: boolean;
  duplicateUrl: boolean;
};

function computeSerpUrlRowDiagnostics(rows: MangoolsCompetitorMetric[]): {
  perRow: SerpUrlRowDiagnostic[];
  missingRowCount: number;
  duplicateRowCount: number;
  rootUrlCount: number;
  rowsWithAuthorityMetrics: number;
  uniqueCanonicalUrlCount: number;
  repeatedDomains: Array<{ domain: string; occurrences: number }>;
  summaryLine: string | null;
} {
  const perRow: SerpUrlRowDiagnostic[] = [];
  const seenCanonical = new Set<string>();
  const uniqueCanonicalUrls = new Set<string>();
  const domainOccurrences = new Map<string, number>();
  let missingRowCount = 0;
  let duplicateRowCount = 0;
  let rootUrlCount = 0;
  let rowsWithAuthorityMetrics = 0;

  for (const row of rows) {
    const norm = normalizeUrlEvidenceKey(row.url);
    const missingUrl = !norm.valid;
    const rootUrl = Boolean(norm.valid && norm.isRootUrl && !norm.search);
    const duplicateUrl = Boolean(
      norm.canonicalUrl && seenCanonical.has(norm.canonicalUrl),
    );

    if (missingUrl) missingRowCount += 1;
    if (rootUrl) rootUrlCount += 1;
    if (duplicateUrl) duplicateRowCount += 1;
    if (
      typeof row.da === "number" ||
      typeof row.pa === "number" ||
      typeof row.lps === "number" ||
      typeof row.refDomains === "number"
    ) {
      rowsWithAuthorityMetrics += 1;
    }
    if (norm.canonicalUrl) {
      seenCanonical.add(norm.canonicalUrl);
      uniqueCanonicalUrls.add(norm.canonicalUrl);
    }
    const domainKey = norm.rootDomain || row.domain?.trim().toLowerCase() || "";
    if (domainKey) {
      domainOccurrences.set(
        domainKey,
        (domainOccurrences.get(domainKey) ?? 0) + 1,
      );
    }

    perRow.push({ missingUrl, rootUrl, duplicateUrl });
  }

  const repeatedDomains = [...domainOccurrences.entries()]
    .filter(([, occurrences]) => occurrences > 1)
    .map(([domain, occurrences]) => ({ domain, occurrences }))
    .toSorted((a, b) => b.occurrences - a.occurrences);

  const partialEvidence =
    missingRowCount > 0 ||
    duplicateRowCount > 0 ||
    repeatedDomains.length > 0 ||
    rootUrlCount > 0 ||
    rowsWithAuthorityMetrics < rows.length;

  let summaryLine: string | null = null;
  if (partialEvidence) {
    const parts = [
      `Coverage: ${rowsWithAuthorityMetrics}/${rows.length} metric rows`,
      `${uniqueCanonicalUrls.size} unique URLs`,
    ];
    if (missingRowCount > 0) parts.push(`${missingRowCount} missing URL(s)`);
    if (duplicateRowCount > 0)
      parts.push(`${duplicateRowCount} duplicate URL(s)`);
    if (rootUrlCount > 0) {
      parts.push(`${rootUrlCount} root URL(s) (domain/uncertain scope)`);
    }
    if (repeatedDomains.length > 0) {
      parts.push(
        `repeated domains: ${repeatedDomains.map((d) => `${d.domain} (${d.occurrences}x)`).join(", ")}`,
      );
    }
    summaryLine = parts.join(" · ");
  }

  return {
    perRow,
    missingRowCount,
    duplicateRowCount,
    rootUrlCount,
    rowsWithAuthorityMetrics,
    uniqueCanonicalUrlCount: uniqueCanonicalUrls.size,
    repeatedDomains,
    summaryLine,
  };
}

function NativeKdSerpBanner({
  keyword,
  nativeKdRecord,
  onCalculateNativeKd,
  onInspectNativeKd,
}: {
  keyword: string | null | undefined;
  nativeKdRecord?: NativeKdRetainedRecord | null;
  onCalculateNativeKd?: (keyword: string) => void;
  onInspectNativeKd?: (record: NativeKdRetainedRecord) => void;
}) {
  if (!keyword || (!onCalculateNativeKd && !onInspectNativeKd)) return null;
  return (
    <div
      className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-base-300 bg-base-200/40 px-3 py-2 text-xs"
      data-testid="serp-native-kd-banner"
    >
      <div className="flex items-center gap-2 min-w-0">
        <FlaskConical className="size-3.5 text-primary shrink-0" />
        <span className="font-medium">Native SERP Competition:</span>
        {nativeKdRecord ? (
          <span className="font-mono">
            {nativeKdRecord.abstained ||
            nativeKdRecord.experimentalScore === null
              ? "Abstained"
              : `${Math.round(nativeKdRecord.experimentalScore)} (Exp · ${Math.round(nativeKdRecord.evidenceConfidence01 * 100)}% conf)`}
          </span>
        ) : (
          <span className="text-base-content/65">
            Not calculated yet (manual trigger only · Engine C inactive_blocked)
          </span>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        {nativeKdRecord && onInspectNativeKd ? (
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => onInspectNativeKd(nativeKdRecord)}
          >
            Breakdown
          </button>
        ) : null}
        {onCalculateNativeKd ? (
          <button
            type="button"
            className="btn btn-outline btn-xs"
            data-testid="serp-native-kd-calc-btn"
            onClick={() => onCalculateNativeKd(keyword)}
          >
            {nativeKdRecord ? "Refresh Native KD" : "Calculate Native KD"}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function SerpAnalysisCard({
  items,
  features,
  keyword,
  projectId,
  loading,
  error,
  errorCorrelationId,
  status,
  unavailableReason,
  providerDiagnostics,
  provider,
  fetchedAt,
  fromCache,
  locationCode,
  languageCode,
  enrichmentAccountBlocked,
  onRetry,
  page,
  pageSize,
  onPageChange,
  mangoolsResult,
  onAnalyzeCompetitionCacheOnly,
  nativeKdRecord,
  onCalculateNativeKd,
  onInspectNativeKd,
}: {
  items: SerpResultItem[];
  /** Normalized features observed in this analysis (spec 011, US1).
   *  Null/absent = none observed — no placeholder section renders. */
  features?: SerpFeatureSet | null;
  keyword?: string | null;
  projectId?: string | null;
  loading: boolean;
  error?: string | null;
  errorCorrelationId?: string | null;
  status?: "ok" | "unavailable" | null;
  unavailableReason?: string | null;
  providerDiagnostics?: Array<{ provider: string; reason: string }> | null;
  provider?: string | null;
  fetchedAt?: string | null;
  fromCache?: boolean;
  locationCode?: number | null;
  languageCode?: string | null;
  enrichmentAccountBlocked?: "account_paused" | "billing" | null;
  onRetry?: () => void;
  page: number;
  pageSize: number;
  onPageChange: (p: number) => void;
  mangoolsResult?: MangoolsKdCalculationResult | null;
  onAnalyzeCompetitionCacheOnly?: (input: {
    keyword: string;
    locationCode?: number;
    languageCode?: string;
  }) => Promise<CachedCompetitionResult>;
  nativeKdRecord?: NativeKdRetainedRecord | null;
  onCalculateNativeKd?: (keyword: string) => void;
  onInspectNativeKd?: (record: NativeKdRetainedRecord) => void;
}) {
  const [competitionLoading, setCompetitionLoading] = useState(false);
  const [competitionError, setCompetitionError] = useState<string | null>(null);
  const [competitionResult, setCompetitionResult] =
    useState<CachedCompetitionResult | null>(null);
  const { oprPanel, findOprMetric } = useOpenPageRankSerpSession({
    projectId,
    keyword,
    locationCode,
    languageCode,
    items,
  });

  useEffect(() => {
    setCompetitionLoading(false);
    setCompetitionError(null);
    setCompetitionResult(null);
  }, [keyword, projectId, locationCode, languageCode]);

  const handleAnalyzeCompetitionCacheOnly = async () => {
    if (!keyword || competitionLoading) return;
    if (!projectId && !onAnalyzeCompetitionCacheOnly) return;

    setCompetitionLoading(true);
    setCompetitionError(null);
    try {
      const response = onAnalyzeCompetitionCacheOnly
        ? await onAnalyzeCompetitionCacheOnly({
            keyword,
            locationCode: locationCode ?? undefined,
            languageCode: languageCode ?? undefined,
          })
        : await analyzeCachedKeywordCompetitionFn({
            data: {
              projectId: projectId!,
              keyword,
              locationCode: locationCode ?? undefined,
              languageCode: languageCode ?? undefined,
            },
          });
      setCompetitionResult(response);
    } catch (err) {
      setCompetitionError(
        err instanceof Error
          ? err.message
          : "Failed to inspect cached competition evidence.",
      );
    } finally {
      setCompetitionLoading(false);
    }
  };

  const totalPages = Math.ceil(items.length / pageSize);
  const pageItems = items.slice(page * pageSize, (page + 1) * pageSize);

  const cacheOnlyCompetitionPanel = keyword ? (
    <SerpCacheCompetitionBanner
      keyword={keyword}
      canInspect={Boolean(projectId || onAnalyzeCompetitionCacheOnly)}
      loading={competitionLoading}
      error={competitionError}
      result={competitionResult}
      onInspect={handleAnalyzeCompetitionCacheOnly}
    />
  ) : null;

  const mangoolsPanel = mangoolsResult ? (
    <MangoolsSerpStrengthPanel mangoolsResult={mangoolsResult} />
  ) : null;

  if (error) {
    return (
      <>
        {cacheOnlyCompetitionPanel}
        {oprPanel}
        {mangoolsPanel}
        <div
          className="rounded-lg border border-error/30 bg-error/10 p-3 text-sm text-error space-y-2"
          role="alert"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="size-4 shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <p className="font-medium text-base-content">
                SERP Analysis Failed
              </p>
              <p className="text-xs text-base-content/80 break-words">
                {error}
              </p>
              {errorCorrelationId && !error.includes(errorCorrelationId) ? (
                <p className="text-[11px] font-mono text-base-content/60">
                  Reference: {errorCorrelationId}
                </p>
              ) : null}
            </div>
          </div>
          {onRetry ? (
            <button className="btn btn-xs" onClick={onRetry}>
              Retry
            </button>
          ) : null}
        </div>
      </>
    );
  }
  if (status === "unavailable") {
    return (
      <>
        {cacheOnlyCompetitionPanel}
        {mangoolsPanel}
        <SerpAnalysisUnavailableState
          reason={unavailableReason}
          diagnostics={providerDiagnostics}
          onRetry={onRetry}
        />
      </>
    );
  }
  if (loading) {
    return (
      <>
        {cacheOnlyCompetitionPanel}
        {mangoolsPanel}
        <SerpAnalysisLoadingState />
      </>
    );
  }
  if (items.length === 0) {
    return (
      <>
        {cacheOnlyCompetitionPanel}
        {mangoolsPanel}
        <SerpAnalysisEmptyState keyword={keyword} />
      </>
    );
  }

  // Feature blocks derive from the stored/normalized feature set only.
  // Organic rows keep their stored ranks verbatim — features never displace
  // or renumber positions (spec 011, S9).
  const featureBlocks = features ? toSerpFeatureBlocks(features) : [];
  // Mobile card rows share the exact same rows + blocks (one data path, two
  // layouts — spec 011, R4). Cards show the current page slice, like the table.
  const cardRows: SerpResultCardRow[] = pageItems.map((item) => ({
    position: item.rank,
    title: item.title ?? "",
    url: item.url,
    domain: item.domain,
    summary: item.description || null,
    featureRefs: [],
    oprMetric: findOprMetric(item),
    metrics: item.metricStatus
      ? {
          status: item.metricStatus,
          domainRank: item.domainRank ?? null,
          pageRank: item.pageRank ?? null,
          referringDomains: item.referringDomains ?? null,
          backlinks: item.backlinks ?? null,
          etv: item.etv ?? null,
          spamScore: item.spamScore ?? null,
          stale: item.stale ?? null,
          provider: item.provider ?? null,
          fetchedAt: item.fetchedAt ?? null,
        }
      : null,
  }));

  const providerLabel = formatSerpProviderLabel(provider);
  const locationLabel = locationCode
    ? (LOCATIONS[locationCode] ?? `Market ${locationCode}`)
    : null;
  const formattedFetchedAt = fetchedAt
    ? new Date(fetchedAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  return (
    <div>
      {cacheOnlyCompetitionPanel}
      {oprPanel}
      {mangoolsPanel}
      <NativeKdSerpBanner
        keyword={keyword}
        nativeKdRecord={nativeKdRecord}
        onCalculateNativeKd={onCalculateNativeKd}
        onInspectNativeKd={onInspectNativeKd}
      />
      {enrichmentAccountBlocked ? (
        <div className="alert alert-warning text-xs p-2 mb-3">
          <span>
            {enrichmentAccountBlocked === "account_paused"
              ? "Competitive metrics paused: provider account is paused. Base SERP results remain intact."
              : "Competitive metrics unavailable due to provider billing or credit exhaustion. Base SERP results remain intact."}
          </span>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-base-content/60">
          <span>{items.length} organic results</span>
          {providerLabel ? (
            <span className="badge badge-ghost badge-xs">
              {providerLabel}
              {fromCache ? " (cached)" : ""}
            </span>
          ) : null}
          {locationLabel ? (
            <span className="badge badge-outline badge-xs">
              {locationLabel}
              {languageCode ? ` · ${languageCode.toUpperCase()}` : ""}
            </span>
          ) : null}
          {formattedFetchedAt ? (
            <span
              className="text-[11px] text-base-content/45"
              title={fetchedAt ?? undefined}
            >
              Updated {formattedFetchedAt}
            </span>
          ) : null}
        </div>
        <ExportToSheetsButton
          headers={["Rank", "Title", "URL", "Domain"]}
          rows={items.map((item) => [
            item.rank,
            item.title ?? "",
            item.url,
            item.domain,
          ])}
          feature="serp_analysis"
        />
      </div>
      {/* Desktop: dense table + feature sections. Mobile (below md): card
          view in place of the table (spec 011, S9 UI). */}
      <div className="hidden md:block">
        <SerpAnalysisTable items={pageItems} findOprMetric={findOprMetric} />
        <SerpFeatureBlocks blocks={featureBlocks} />
      </div>
      <div className="md:hidden">
        <SerpResultCards rows={cardRows} blocks={featureBlocks} />
      </div>
      <SerpAnalysisPagination
        page={page}
        totalPages={totalPages}
        onPageChange={onPageChange}
      />
    </div>
  );
}

function SerpAnalysisTable({
  items,
  findOprMetric,
}: {
  items: SerpResultItem[];
  findOprMetric: (item: SerpResultItem) => OpenPageRankDomainMetric | null;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="table table-xs w-full">
        <thead>
          <tr className="text-xs text-base-content/60">
            <th className="w-8">#</th>
            <th>Page</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const oprMetric = findOprMetric(item);
            return (
              <tr
                key={`${item.rank}-${item.url}`}
                className="hover:bg-base-200/50"
              >
                <td className="font-mono text-base-content/50 text-xs">
                  {item.rank}
                </td>
                <td className="min-w-0 max-w-0">
                  <div className="flex flex-col gap-0.5">
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-primary hover:underline truncate flex items-center gap-1"
                      title={item.title}
                    >
                      {item.title || item.url}
                      <ExternalLink className="size-3 shrink-0 opacity-40" />
                    </a>
                    <span className="text-xs text-base-content/40 truncate">
                      {item.domain}
                    </span>
                    {item.description ? (
                      <span className="text-xs text-base-content/60 line-clamp-2">
                        {item.description}
                      </span>
                    ) : null}
                    {item.metricStatus ? (
                      <CompetitorMetricsLine item={item} />
                    ) : null}
                    {oprMetric ? (
                      <OpenPageRankSerpRowBadge metric={oprMetric} />
                    ) : null}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Expanded competitor row (spec 007). Value semantics: an explicit provider
 * zero renders as 0; a missing metric renders as —; rows whose enrichment
 * failed or returned nothing carry an explicit status label. The base row
 * above always renders regardless of enrichment state.
 */
function CompetitorMetricsLine({ item }: { item: SerpResultItem }) {
  const providerTooltip = item.provider
    ? `Provider: ${item.provider}${item.fetchedAt ? ` (observed ${item.fetchedAt})` : ""}`
    : "DataForSEO competitive metrics";

  return (
    <span
      className="text-xs text-base-content/60 flex flex-wrap gap-x-3 gap-y-0.5"
      title={providerTooltip}
    >
      <span title="DataForSEO Domain Rank">
        DR {metricValue(item.domainRank)}
      </span>
      <span title="DataForSEO Page Rank">PR {metricValue(item.pageRank)}</span>
      <span title="Referring domains">
        Ref.domains {metricValue(item.referringDomains)}
      </span>
      <span title="Backlinks">Links {metricValue(item.backlinks)}</span>
      <span title="Provider-estimated traffic (not first-party analytics)">
        Est.traffic {metricValue(item.etv)}
      </span>
      {item.spamScore !== null && item.spamScore !== undefined ? (
        <span title="Backlinks Spam / Risk Score">
          Spam {metricValue(item.spamScore)}
        </span>
      ) : null}
      {item.stale ? (
        <span
          className="badge badge-warning badge-xs"
          title="Stale cache fallback after refresh failure"
        >
          stale
        </span>
      ) : null}
      {item.metricStatus !== "available" ? (
        <span className="text-warning">{item.metricStatus}</span>
      ) : null}
    </span>
  );
}

function metricValue(value: number | null | undefined): string {
  return typeof value === "number" ? String(value) : "—";
}

function SerpAnalysisPagination({
  page,
  totalPages,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  onPageChange: (p: number) => void;
}) {
  if (totalPages <= 1) return null;

  return (
    <div className="flex items-center justify-between mt-3 pt-3 border-t border-base-200">
      <span className="text-xs text-base-content/50">
        Page {page + 1} of {totalPages}
      </span>
      <div className="flex gap-1">
        <button
          className="btn btn-ghost btn-xs"
          disabled={page === 0}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft className="size-3.5" />
          Prev
        </button>
        <button
          className="btn btn-ghost btn-xs"
          disabled={page >= totalPages - 1}
          onClick={() => onPageChange(page + 1)}
        >
          Next
          <ChevronRight className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

function SerpAnalysisLoadingState() {
  return (
    <div className="space-y-2" role="status" aria-label="Loading SERP analysis">
      {Array.from({ length: 8 }).map((_, index) => (
        <div
          key={index}
          className="h-8 rounded bg-base-200 animate-pulse"
          style={{ animationDelay: `${index * 50}ms` }}
        />
      ))}
    </div>
  );
}

function SerpAnalysisEmptyState({ keyword }: { keyword?: string | null }) {
  return (
    <div className="text-sm text-base-content/50 text-center py-8">
      <p>
        {keyword
          ? "No SERP details available for this keyword."
          : "Analyze the exact keyword or select a discovered keyword to load its SERP."}
      </p>
      {keyword ? (
        <p className="mt-1">Try clicking another keyword to load data.</p>
      ) : null}
    </div>
  );
}

function SerpAnalysisUnavailableState({
  reason,
  diagnostics,
  onRetry,
}: {
  reason?: string | null;
  diagnostics?: Array<{ provider: string; reason: string }> | null;
  onRetry?: () => void;
}) {
  return (
    <div
      className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm space-y-2.5"
      data-testid="serp-unavailable-state"
      role="status"
    >
      <div className="flex items-start gap-2">
        <Info className="size-4 text-warning shrink-0 mt-0.5" />
        <div className="space-y-1.5 min-w-0">
          <p className="font-medium text-base-content">
            Live SERP Provider Not Configured
          </p>
          <p className="text-xs text-base-content/75">
            {reason ||
              "No live SERP provider is currently active. Configure Serper.dev or Zenserp in Settings to inspect live Google search results."}
          </p>
          {diagnostics && diagnostics.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {diagnostics.map((d) => (
                <span
                  key={d.provider}
                  className="badge badge-outline badge-xs font-mono text-[10px]"
                >
                  {d.provider}: {d.reason}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>
      {onRetry ? (
        <button className="btn btn-xs btn-ghost" onClick={onRetry}>
          Check again
        </button>
      ) : null}
    </div>
  );
}

export function MangoolsSerpStrengthPanel({
  mangoolsResult,
}: {
  mangoolsResult: MangoolsKdCalculationResult;
}) {
  const diagnostics = computeSerpUrlRowDiagnostics(
    mangoolsResult.competitorMetrics,
  );
  return (
    <div
      className="rounded-lg border border-primary/25 bg-primary/5 p-3 mb-3 space-y-2 text-xs"
      data-testid="serp-mangools-competitors-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-primary">
          Mangools SERP &amp; Competitor Strength
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Direct provider KD: numeric 0 is a valid score and must be
              preserved; null means the provider returned no score. */}
          <span className="badge badge-primary badge-xs">
            KD:{" "}
            {mangoolsResult.keywordDifficulty != null
              ? `${mangoolsResult.keywordDifficulty} (${getMangoolsDifficultyMeta(mangoolsResult.keywordDifficulty).label})`
              : "Unavailable"}
          </span>
          <span className="badge badge-outline badge-xs">
            {mangoolsResult.platform}
          </span>
          {hasMeaningfulSearchIntent(mangoolsResult.searchIntent) ? (
            <span className="badge badge-ghost badge-xs">
              Intent: {formatSearchIntentText(mangoolsResult.searchIntent)}
            </span>
          ) : null}
          {mangoolsResult.serpFeatures &&
          mangoolsResult.serpFeatures.length > 0 ? (
            <span
              className="badge badge-ghost badge-xs"
              title={mangoolsResult.serpFeatures.join(", ")}
            >
              {mangoolsResult.serpFeatures.length} SERP feature(s)
            </span>
          ) : null}
          {mangoolsResult.evidencePersistenceWarning ? (
            <span
              className="badge badge-warning badge-xs"
              title={mangoolsResult.evidencePersistenceWarning}
            >
              Partial Cache
            </span>
          ) : null}
        </div>
      </div>
      {diagnostics.summaryLine ? (
        <p
          className="text-[11px] text-base-content/65"
          data-testid="serp-mangools-coverage-summary"
        >
          {diagnostics.summaryLine}
        </p>
      ) : null}
      {mangoolsResult.competitorMetrics.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="table table-xs w-full">
            <thead>
              <tr className="text-[11px] text-base-content/60">
                <th>#</th>
                <th>Domain / Page</th>
                <th className="text-right">DA</th>
                <th className="text-right">PA</th>
                <th className="text-right">CF</th>
                <th className="text-right">TF</th>
                <th className="text-right">RefDom</th>
                <th className="text-right">LPS</th>
                <th className="text-right">EV</th>
              </tr>
            </thead>
            <tbody>
              {mangoolsResult.competitorMetrics.slice(0, 10).map((c, index) => {
                const rowDiagnostic = diagnostics.perRow[index];
                return (
                  <tr key={`${c.rank}-${c.url}`}>
                    <td className="font-mono">{c.rank}</td>
                    <td className="max-w-[180px]">
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <span className="truncate" title={c.title || c.url}>
                          {c.domain || c.url}
                        </span>
                        <div className="flex flex-wrap gap-1">
                          {rowDiagnostic?.missingUrl ? (
                            <span
                              className="badge badge-warning badge-xs"
                              data-testid="serp-mangools-missing-url"
                            >
                              Missing URL
                            </span>
                          ) : null}
                          {rowDiagnostic?.rootUrl ? (
                            <span
                              className="badge badge-ghost badge-xs"
                              title="URL authority scope is domain-level or uncertain, never verified product-page authority"
                              data-testid="serp-mangools-root-url"
                            >
                              Root URL (domain/uncertain scope)
                            </span>
                          ) : null}
                          {rowDiagnostic?.duplicateUrl ? (
                            <span
                              className="badge badge-outline badge-xs"
                              data-testid="serp-mangools-duplicate-url"
                            >
                              Duplicate URL
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </td>
                    <td className="text-right font-mono">{c.da ?? "—"}</td>
                    <td className="text-right font-mono">{c.pa ?? "—"}</td>
                    <td className="text-right font-mono">{c.cf ?? "—"}</td>
                    <td className="text-right font-mono">{c.tf ?? "—"}</td>
                    <td className="text-right font-mono">
                      {c.refDomains ?? "—"}
                    </td>
                    <td className="text-right font-mono font-semibold">
                      {c.lps ?? "—"}
                    </td>
                    <td className="text-right font-mono">{c.ev ?? "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-[11px] text-base-content/60">
          SERP competitor metrics breakdown is disabled or unavailable for this
          lookup.
        </p>
      )}
    </div>
  );
}

export function SerpCacheCompetitionBanner({
  keyword,
  canInspect,
  loading,
  error,
  result,
  onInspect,
}: {
  keyword: string;
  canInspect: boolean;
  loading: boolean;
  error: string | null;
  result: CachedCompetitionResult | null;
  onInspect: () => void;
}) {
  return (
    <div
      className="rounded-lg border border-base-300 bg-base-200/40 p-2.5 mb-3 space-y-2 text-xs"
      data-testid="serp-cache-competition-banner"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-base-content/75">
          <ShieldCheck className="size-3.5 text-primary shrink-0" />
          <span className="font-medium">Offline Competition Intelligence</span>
          <span className="badge badge-outline badge-xs font-mono">
            0 credits
          </span>
        </div>
        <button
          type="button"
          className="btn btn-xs btn-outline gap-1"
          disabled={!canInspect || loading}
          onClick={onInspect}
          title={
            canInspect
              ? `Inspect cached SERP competition for "${keyword}" (0 external calls)`
              : "Project context required to inspect cached competition"
          }
          data-testid="serp-analyze-cache-only-btn"
        >
          {loading ? <Loader2 className="size-3 animate-spin" /> : null}
          Analyze Competition (Cache Only)
        </button>
      </div>

      {error ? (
        <div className="text-[11px] text-error" role="alert">
          {error}
        </div>
      ) : null}

      {result ? <CacheCompetitionResultDetails result={result} /> : null}
    </div>
  );
}

/**
 * Neutral, honest rendering of one cached competition assessment. Weak-page
 * evidence is always labeled "Observed low-authority pages" (never "easy to
 * outrank"), and the "No numeric KD fabricated" note accompanies every
 * non-direct-mode result.
 */
export function CacheCompetitionResultDetails({
  result,
}: {
  result: CachedCompetitionResult;
}) {
  const [expanded, setExpanded] = useState(false);
  const comp = result.resolution.competitionAssessment;
  const gov = result.kdGovernance;
  const intentAvailable = comp
    ? hasMeaningfulSearchIntent(comp.searchIntent)
    : false;
  const serpFeaturesAvailable =
    comp && comp.serpFeatures.length > 0 ? comp.serpFeatures : null;
  const directOrHistoricalAvailable =
    result.resolution.kdMode === "direct_provider" &&
    result.resolution.keywordDifficulty != null;
  const measuredAtIso =
    result.resolution.providerMeasuredAt ?? result.resolution.fetchedAt;
  const measuredDate = measuredAtIso
    ? new Date(measuredAtIso).toLocaleDateString(undefined, {
        dateStyle: "medium",
      })
    : null;
  const weakerPages = comp?.availableWeakerPageEvidence ?? [];

  return (
    <div
      className="rounded border border-base-300 bg-base-100 p-2.5 space-y-1.5 text-[11px] text-start"
      data-testid="serp-cache-competition-result"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium">
            {result.found ? result.resolution.kdMode : "unavailable"}
          </span>
          <span
            className={`badge badge-xs ${
              result.resolution.freshness === "stale"
                ? "badge-warning badge-outline"
                : "badge-ghost"
            }`}
            data-testid="serp-kd-freshness-status"
          >
            {result.resolution.freshness === "stale" ? "Stale" : "Current"}
          </span>
          {measuredDate ? (
            <span className="text-base-content/55">
              Measured {measuredDate}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <span className="badge badge-ghost badge-xs">
            {directOrHistoricalAvailable
              ? `${getKdSourceLabel(result.resolution.kdSource)} KD: ${result.resolution.keywordDifficulty}`
              : "No numeric KD fabricated"}
          </span>
          <span
            className="badge badge-warning badge-outline badge-xs"
            data-testid="serp-engine-c-status"
          >
            Engine C: inactive_blocked
          </span>
        </div>
      </div>

      {gov ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded bg-base-200/50 px-2 py-1 text-[10px] text-base-content/70"
          data-testid="serp-kd-cost-preview"
        >
          <span>
            Estimated enrichment cost (preview):{" "}
            <strong className="font-mono">
              {gov.estimatedEnrichmentCost.estimatedCredits}
            </strong>{" "}
            credits ({gov.estimatedEnrichmentCost.uniqueCompetitorUrls} URLs) ·{" "}
            <span className="text-success font-medium">0 credits spent</span>
          </span>
          <span className="text-base-content/55">
            Live execution disabled · Confirmation required
          </span>
        </div>
      ) : null}

      {!comp ? (
        <div className="text-base-content/65">{result.message}</div>
      ) : (
        <div className="space-y-1 text-base-content/80">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              Organic:{" "}
              <strong className="font-mono">{comp.organicResultCount}</strong> ·
              Unique domains:{" "}
              <strong className="font-mono">{comp.uniqueDomainCount}</strong> ·
              Observed low-authority pages:{" "}
              <strong className="font-mono">{weakerPages.length}</strong> ·
              Coverage: <strong>{result.resolution.evidenceCoverage}</strong>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-xs h-5 min-h-0 px-1.5 text-[10px]"
              aria-expanded={expanded}
              data-testid="serp-competition-evidence-toggle"
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? "Hide Evidence" : "Show Competition Evidence"}
            </button>
          </div>
          {(() => {
            const rootUrlCount = comp.evidenceQuality.rootUrlCount ?? 0;
            const verifiedCount =
              comp.evidenceQuality.verifiedUrlLevelAuthorityCount ?? 0;
            if (
              rootUrlCount === 0 &&
              verifiedCount === 0 &&
              comp.evidenceQuality.invalidOrMissingUrlCount === 0
            ) {
              return null;
            }
            return (
              <div className="text-base-content/65">
                URL evidence scope:{" "}
                {verifiedCount > 0
                  ? `${verifiedCount} product page(s) with verified URL-level authority`
                  : "no verified URL-level product-page authority"}
                {rootUrlCount > 0
                  ? ` · ${rootUrlCount} root URL(s) (domain/uncertain scope)`
                  : ""}
                {comp.evidenceQuality.invalidOrMissingUrlCount > 0
                  ? ` · ${comp.evidenceQuality.invalidOrMissingUrlCount} missing/invalid URL(s)`
                  : ""}
              </div>
            );
          })()}
          {comp.repeatedRankingDomains.length > 0 ? (
            <div className="text-base-content/65">
              Repeated domains:{" "}
              {comp.repeatedRankingDomains
                .map((d) => `${d.domain} (${d.occurrences}x)`)
                .join(", ")}
            </div>
          ) : null}
          {comp.missingLinkEvidence.length > 0 ? (
            <div className="text-warning">
              Missing link metrics: {comp.missingLinkEvidence.join(", ")}
            </div>
          ) : null}
          {(intentAvailable || serpFeaturesAvailable) && comp ? (
            <div className="text-base-content/65">
              {intentAvailable
                ? `Search intent: ${formatSearchIntentText(comp.searchIntent)}`
                : null}
              {intentAvailable && serpFeaturesAvailable ? " · " : null}
              {serpFeaturesAvailable
                ? `SERP features: ${serpFeaturesAvailable.length} observed (${serpFeaturesAvailable.join(", ")})`
                : null}
            </div>
          ) : null}

          {expanded ? (
            <div
              className="mt-1.5 rounded border border-base-300 bg-base-200/35 p-2 space-y-1.5"
              data-testid="serp-competition-evidence-panel"
            >
              <div className="text-[10px] font-semibold text-base-content/75">
                Unavailable Reasons &amp; Governance
              </div>
              <div className="text-[10px] text-base-content/65">
                {(
                  gov?.unavailableReasons ??
                  result.resolution.missingEvidenceReasons
                ).join(" · ")}
              </div>
              {weakerPages.length > 0 ? (
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold text-base-content/75">
                    Observed Low-Authority Candidates (descriptive only)
                  </div>
                  <ul className="space-y-1">
                    {weakerPages.slice(0, 5).map((item) => (
                      <li
                        key={`${item.rank}-${item.canonicalUrl}`}
                        dir="auto"
                        className="flex flex-wrap items-center justify-between gap-2 rounded bg-base-100 px-2 py-1 text-[10px] border border-base-300/70"
                      >
                        <span className="truncate font-mono">
                          #{item.rank} · {item.domain}
                        </span>
                        <span className="text-base-content/60 font-mono">
                          DA {item.da ?? "—"} · PA {item.pa ?? "—"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="text-[10px] text-base-content/60">
                  No low-authority URL candidates observed in cached SERP.
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
