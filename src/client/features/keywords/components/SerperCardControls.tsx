import { Loader2, Search, Sparkles } from "lucide-react";
import { LocationSelect } from "@/client/components/LocationSelect";
import type { ProjectRelevanceCategory } from "@/server/features/keywords/services/research/project-relevance";
import type { UnifiedCoverageStats } from "@/server/features/keywords/services/research/unified-discovery";

export type RelevanceFilterValue =
  | "all"
  | "high_relevant"
  | ProjectRelevanceCategory;

function parseFilterValue(val: string): RelevanceFilterValue {
  switch (val) {
    case "high_relevant":
    case "direct_commercial":
    case "transactional":
    case "informational":
    case "broader_topical":
    case "low_relevance":
    case "unknown":
      return val;
    default:
      return "all";
  }
}

type HeaderProps = {
  fetchedAt: string | null;
  fromCache: boolean;
  creditsConsumed: number | null;
  query: string;
  locationCode: number;
  languageCode: "ar" | "en";
  isChecking: boolean;
  isAssembling: boolean;
  onQueryChange: (val: string) => void;
  onLocationChange: (code: number) => void;
  onLanguageChange: (lang: "ar" | "en") => void;
  onCheck: () => void;
  onAssembleCached: () => void;
};

export function SerperCardControls({
  fetchedAt,
  fromCache,
  creditsConsumed,
  query,
  locationCode,
  languageCode,
  isChecking,
  isAssembling,
  onQueryChange,
  onLocationChange,
  onLanguageChange,
  onCheck,
  onAssembleCached,
}: HeaderProps) {
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-base-200 pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-bold text-base flex items-center gap-2">
              <Sparkles className="size-4 text-primary" />
              Serper Autocomplete &amp; Unified Intelligence
            </h3>
            <span className="badge badge-outline badge-xs text-[10px]">
              Serper
            </span>
            {fetchedAt && (
              <span className="badge badge-ghost badge-xs text-[10px]">
                {fromCache ? "Cached · 0 credits" : "Observed"}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-base-content/70">
            Cache-first unified discovery, standalone seed KD hydration,
            project-aware relevance, and selective batch metric enrichment.
          </p>
        </div>
        {creditsConsumed !== null && (
          <span className="badge badge-sm badge-ghost font-mono">
            Observed cost: {creditsConsumed}u
          </span>
        )}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label className="input input-bordered input-sm flex flex-1 items-center gap-2 min-w-0">
          <Search className="size-3.5 text-base-content/50 shrink-0" />
          <input
            dir="auto"
            type="text"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Enter Arabic or English seed keyword..."
            className="grow bg-transparent outline-none min-w-0"
          />
        </label>
        <LocationSelect
          value={locationCode}
          onChange={onLocationChange}
          className="w-full sm:w-44"
        />
        <select
          aria-label="Autocomplete language"
          className="select select-bordered select-sm w-full sm:w-32"
          value={languageCode}
          onChange={(e) =>
            onLanguageChange(e.target.value === "en" ? "en" : "ar")
          }
        >
          <option value="ar">Arabic (ar)</option>
          <option value="en">English (en)</option>
        </select>
        <button
          type="button"
          className="btn btn-primary btn-sm shrink-0"
          disabled={!query.trim() || isChecking}
          onClick={onCheck}
        >
          {isChecking ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Search className="size-3.5" />
          )}
          Check Autocomplete
        </button>
        <button
          type="button"
          className="btn btn-outline btn-sm shrink-0"
          disabled={isAssembling}
          onClick={onAssembleCached}
        >
          {isAssembling && <Loader2 className="size-3.5 animate-spin" />}
          All Cached (0u)
        </button>
      </div>
    </>
  );
}

export function SerperCoverageBar({
  coverage,
  totalRows,
  relevanceFilter,
  onFilterChange,
}: {
  coverage: UnifiedCoverageStats;
  totalRows: number;
  relevanceFilter: RelevanceFilterValue;
  onFilterChange: (next: RelevanceFilterValue) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-base-200/40 px-3 py-2 text-[11px]">
      <div className="flex flex-wrap gap-3">
        <span>
          Unique: <strong>{coverage.totalUnique}</strong>
        </span>
        <span>
          Direct Commercial:{" "}
          <strong>{coverage.byProjectCategory.direct_commercial}</strong>
        </span>
        <span>
          Low Relevance:{" "}
          <strong>{coverage.byProjectCategory.low_relevance}</strong>
        </span>
        <span>
          Volume:{" "}
          <strong>
            {coverage.withSearchVolume}/{coverage.totalUnique}
          </strong>
        </span>
        <span>
          KD:{" "}
          <strong>
            {coverage.withKd}/{coverage.totalUnique}
          </strong>
        </span>
        <span>
          CPC:{" "}
          <strong>
            {coverage.withCpc}/{coverage.totalUnique}
          </strong>
        </span>
      </div>
      <select
        aria-label="Filter by relevance category"
        className="select select-bordered select-xs"
        value={relevanceFilter}
        onChange={(e) => onFilterChange(parseFilterValue(e.target.value))}
      >
        <option value="all">All ({totalRows})</option>
        <option value="high_relevant">High Relevance</option>
        <option value="direct_commercial">Direct Commercial</option>
        <option value="transactional">Transactional</option>
        <option value="informational">Informational</option>
        <option value="broader_topical">Broader Topical</option>
        <option value="low_relevance">Low Relevance</option>
      </select>
    </div>
  );
}
