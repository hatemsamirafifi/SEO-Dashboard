import { useState } from "react";
import { Coins, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useKeywordSavedTrackedStatus } from "@/client/features/keywords/hooks/useKeywordSavedTrackedStatus";
import { useSerperCardActions } from "@/client/features/keywords/hooks/useSerperCardActions";
import { useSerperDiscovery } from "@/client/features/keywords/hooks/useSerperDiscovery";
import { LOCATION_OPTIONS } from "@/shared/keyword-locations";
import { BulkEnrichmentPanel } from "./BulkEnrichmentPanel";
import { SerpDiscoveryInsightsPanel } from "./SerpDiscoveryInsightsPanel";
import {
  type RelevanceFilterValue,
  SerperCardControls,
  SerperCoverageBar,
} from "./SerperCardControls";
import { CalculateKdModal } from "./CalculateKdModal";
import { SerperBulkActionsBar } from "./SerperBulkActionsBar";
import { SerperKeywordsTable } from "./SerperKeywordsTable";
import { RankTrackingConfigChooser } from "./SerperRankTracking";

const DEFAULT_SEED_KEYWORD = "إنشاء ملاعب صناعية";

type Props = {
  projectId: string;
  initialKeyword?: string;
  initialLocationCode?: number;
};

export function SerperAutocompleteCard({
  projectId,
  initialKeyword = "",
  initialLocationCode = 2818,
}: Props) {
  const [query, setQuery] = useState(initialKeyword);
  const [locationCode, setLocationCode] = useState(initialLocationCode);
  const [languageCode, setLanguageCode] = useState<"ar" | "en">("ar");
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [relevanceFilter, setRelevanceFilter] =
    useState<RelevanceFilterValue>("all");
  const [selectedKeywords, setSelectedKeywords] = useState<Set<string>>(
    () => new Set(),
  );

  const discovery = useSerperDiscovery({
    projectId,
    query,
    locationCode,
    languageCode,
    pendingToken,
    setPendingToken,
  });
  const {
    rows,
    unifiedMeta,
    fetchedAt,
    fromCache,
    creditsConsumed,
    statusMessage,
    unifiedCachedMutation,
    checkMutation,
    runMutation,
    overrideMutation,
  } = discovery;

  const status = useKeywordSavedTrackedStatus({
    projectId,
    locationCode,
    languageCode,
    keywords: rows.map((row) => row.keyword),
    enabled: rows.length > 0,
  });

  const locationLabel =
    LOCATION_OPTIONS.find((option) => option.code === locationCode)?.label ??
    `Location ${locationCode}`;
  const marketLabel = `${locationLabel} · ${languageCode}`;

  const actions = useSerperCardActions({
    projectId,
    locationCode,
    languageCode,
    marketLabel,
    rows,
    relevanceFilter,
    selectedKeywords,
    setSelectedKeywords,
    savedStatusByKeyword: status.savedStatusByKeyword,
  });

  return (
    <div
      dir="auto"
      className="rounded-box border border-base-300 bg-base-100 p-4 sm:p-5 space-y-4 shadow-xs min-w-0"
      data-testid="serper-autocomplete-card"
    >
      <SerperCardControls
        fetchedAt={fetchedAt}
        fromCache={fromCache}
        creditsConsumed={creditsConsumed}
        query={query}
        locationCode={locationCode}
        languageCode={languageCode}
        isChecking={checkMutation.isPending}
        isAssembling={unifiedCachedMutation.isPending}
        onQueryChange={(val) => {
          setQuery(val);
          setPendingToken(null);
        }}
        onLocationChange={(code) => {
          setLocationCode(code);
          setPendingToken(null);
        }}
        onLanguageChange={(lang) => {
          setLanguageCode(lang);
          setPendingToken(null);
        }}
        onCheck={() => checkMutation.mutate()}
        onAssembleCached={() => unifiedCachedMutation.mutate()}
      />

      {unifiedMeta?.coverage && (
        <SerperCoverageBar
          coverage={unifiedMeta.coverage}
          totalRows={rows.length}
          relevanceFilter={relevanceFilter}
          onFilterChange={setRelevanceFilter}
        />
      )}

      {unifiedMeta && (
        <SerpDiscoveryInsightsPanel
          seedEvidence={unifiedMeta.seedEvidence}
          relatedSearches={unifiedMeta.relatedSearches}
          peopleAlsoAsk={unifiedMeta.peopleAlsoAsk}
          hasCachedSerp={unifiedMeta.serpFeaturesMeta.hasCachedSerp}
          relatedSearchesStatus={
            unifiedMeta.serpFeaturesMeta.relatedSearchesStatus
          }
          peopleAlsoAskStatus={unifiedMeta.serpFeaturesMeta.peopleAlsoAskStatus}
        />
      )}

      {rows.length > 0 && (
        <SerperBulkActionsBar
          selectedCount={selectedKeywords.size}
          allVisibleSelected={actions.allVisibleSelected}
          isSaving={actions.saveMutation.isPending}
          isTrackingPending={actions.addTrackingMutation.isPending}
          onToggleSelectAll={actions.handleToggleSelectAll}
          onSaveSelected={() =>
            actions.handleSaveKeywords([...selectedKeywords])
          }
          onTrackSelected={() =>
            actions.handleAddToRankTracking([...selectedKeywords])
          }
          onClearSelection={() => setSelectedKeywords(new Set())}
          hasAnyActiveConfig={
            actions.configsQuery.data
              ? actions.configsQuery.data.length > 0
              : undefined
          }
          marketLabel={marketLabel}
        />
      )}

      {rows.length > 0 && (
        <BulkEnrichmentPanel
          projectId={projectId}
          locationCode={locationCode}
          languageCode={languageCode}
          seedKeyword={query.trim() || DEFAULT_SEED_KEYWORD}
          selectedKeywords={[...selectedKeywords]}
          onSelectHighRelevanceMissing={actions.selectHighRelevanceMissing}
          onSelectMissingAny={actions.selectAllMissing}
          onClearSelection={() => setSelectedKeywords(new Set())}
          onEnriched={() => unifiedCachedMutation.mutate()}
          enrichRequest={actions.enrichRequest}
          onEnrichRequestConsumed={() => actions.setEnrichRequest(null)}
        />
      )}

      {statusMessage && (
        <div className="rounded-lg border border-base-200 bg-base-200/40 p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <span>{statusMessage}</span>
          {pendingToken && (
            <button
              type="button"
              className="btn btn-xs bg-amber-600 hover:bg-amber-700 text-white border-amber-600 gap-1"
              disabled={runMutation.isPending}
              onClick={() => runMutation.mutate()}
            >
              {runMutation.isPending ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Coins className="size-3" />
              )}
              Confirm &amp; Spend 1 Query
            </button>
          )}
        </div>
      )}

      <SerperKeywordsTable
        rows={actions.sortedVisibleRows}
        selectedKeywords={selectedKeywords}
        fromCache={fromCache}
        fetchedAt={fetchedAt}
        isOverriding={overrideMutation.isPending}
        isSaving={actions.saveMutation.isPending}
        savedStatusByKeyword={status.savedStatusByKeyword}
        trackedStatusByKeyword={status.trackedStatusByKeyword}
        sortField={actions.sortField}
        sortDir={actions.sortDir}
        onToggleSort={actions.handleToggleSort}
        allVisibleSelected={actions.allVisibleSelected}
        someVisibleSelected={actions.someVisibleSelected}
        onToggleSelectAll={actions.handleToggleSelectAll}
        onToggleKeyword={actions.toggleKeyword}
        onOverrideCategory={(keyword, category) =>
          overrideMutation.mutate({ keyword, category })
        }
        onSaveKeyword={(keyword) => actions.handleSaveKeywords([keyword])}
        onCalculateKd={(keyword) => actions.setCalculateKdKeyword(keyword)}
        onAddToRankTracking={(keyword) =>
          actions.handleAddToRankTracking([keyword])
        }
        onEnrichKeyword={actions.handleEnrichKeyword}
      />

      {actions.calculateKdKeyword && (
        <CalculateKdModal
          isOpen
          onClose={() => actions.setCalculateKdKeyword(null)}
          keyword={actions.calculateKdKeyword}
          projectId={projectId}
          locationCode={locationCode}
          languageCode={languageCode}
          onSuccess={(result) => {
            if (result.keywordDifficulty === null) {
              toast.info("Provider reported no difficulty for this term.");
            } else {
              toast.success(
                `Cached KD refresh: ${result.keywordDifficulty}/100 (0 extra calls).`,
              );
            }
            // Refresh the unified table & seed overview straight from cache.
            unifiedCachedMutation.mutate();
          }}
        />
      )}

      {actions.pendingTracking && (
        <RankTrackingConfigChooser
          keywords={actions.pendingTracking.keywords}
          configs={actions.configSummaries}
          locationLabel={marketLabel}
          isPending={actions.addTrackingMutation.isPending}
          onPick={(configId, domain) => {
            const keywords = actions.pendingTracking?.keywords ?? [];
            actions.setPendingTracking(null);
            actions.addTrackingMutation.mutate({
              configId,
              domain,
              keywords,
            });
          }}
          onClose={() => actions.setPendingTracking(null)}
        />
      )}
    </div>
  );
}
