import { AreaTrendChart } from "@/client/features/keywords/components/AreaTrendChart";
import { IntentBadge } from "@/client/features/keywords/components/IntentBadge";
import { cpcConversionTooltip } from "@/client/features/keywords/components/KeywordUi";
import {
  KgrOverviewCard,
  rowToKgrCandidate,
} from "@/client/features/keywords/components/KgrOverviewCard";
import { Sparkles } from "lucide-react";
import { formatNumber } from "@/client/features/keywords/utils";
import { LOCATIONS } from "@/client/features/keywords/locations";
import type { KeywordResearchRow } from "@/types/keywords";
import type { KeywordResearchControllerState } from "./types";

function formatMangoolsUpdatedAt(updatedAt: string | null): string | null {
  if (!updatedAt) return null;
  const parsed = Date.parse(updatedAt);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/**
 * Cached Mangools KD attribution for the seed overview: a Mangools badge and
 * the formatted provider `updatedAt` timestamp (plus a "no score cached" note
 * when the cached snapshot carries no numeric KD).
 */
function SeedKdAttribution({
  difficulty,
  updatedAt,
  stale,
}: {
  difficulty: number | null;
  updatedAt: string | null;
  stale: boolean | undefined;
}) {
  const formattedAt = formatMangoolsUpdatedAt(updatedAt);
  return (
    <p
      className="text-[11px] text-base-content/60"
      data-testid="seed-mangools-kd-attribution"
    >
      Mangools
      {difficulty == null ? " · no difficulty score cached" : ""}
      {stale ? " (stale)" : ""}
      {formattedAt ? ` · observed ${formattedAt}` : ""}
    </p>
  );
}

function SeedKdCell({
  keywordDifficulty,
  mangoolsDifficulty,
  onCalculateKd,
}: {
  keywordDifficulty: number | null;
  mangoolsDifficulty:
    | {
        difficulty: number | null;
        updatedAt: string | null;
        stale?: boolean;
      }
    | null
    | undefined;
  onCalculateKd: () => void;
}) {
  const hasKd = keywordDifficulty != null;
  return (
    <div
      data-testid="exact-keyword-difficulty-cell"
      className="min-w-0 space-y-1"
    >
      <dt className="text-xs text-base-content/70">Keyword difficulty</dt>
      <dd className="text-lg font-semibold tabular-nums">
        {hasKd ? (
          <span className="flex flex-wrap items-center gap-1.5">
            <span>{formatNumber(keywordDifficulty)}</span>
            {mangoolsDifficulty ? (
              <span
                className="badge badge-primary badge-outline badge-xs text-[9px]"
                data-testid="seed-mangools-kd-badge"
              >
                Mangools
              </span>
            ) : null}
          </span>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <span>—</span>
            <button
              type="button"
              className="btn btn-ghost btn-xs text-primary font-normal text-xs gap-1 px-1 h-6 min-h-0"
              onClick={onCalculateKd}
              title="Calculate KD on-demand via Mangools (1 lookup)"
            >
              <Sparkles className="size-3 shrink-0" />
              <span>Calculate KD</span>
            </button>
          </div>
        )}
      </dd>
      {mangoolsDifficulty ? (
        <SeedKdAttribution
          difficulty={mangoolsDifficulty.difficulty}
          updatedAt={mangoolsDifficulty.updatedAt}
          stale={mangoolsDifficulty.stale}
        />
      ) : null}
    </div>
  );
}

/** Primary CPC with conversion provenance tooltip (display currency first). */
function SeedCpcRow({ row }: { row: KeywordResearchRow | null | undefined }) {
  const formattedCpc =
    row?.cpc == null
      ? "—"
      : [row.cpc.toFixed(2), row.cpcCurrencyCode].filter(Boolean).join(" ");
  const tooltip = row ? cpcConversionTooltip(row) : null;
  return <span title={tooltip ?? undefined}>{formattedCpc}</span>;
}

function resolveSeedDifficultyAndStatus(params: {
  searchedKeyword: string;
  overview: KeywordResearchControllerState["seedOverview"];
  pending: boolean;
  isError: boolean;
  onDemandKdMap: KeywordResearchControllerState["onDemandKdMap"];
}) {
  const row = params.overview?.row;
  const normalizedSeedKey = params.searchedKeyword
    .trim()
    .normalize("NFC")
    .toLowerCase();
  const mapKdEntry = params.onDemandKdMap?.get(normalizedSeedKey) ?? null;
  const effectiveMangoolsDifficulty =
    row?.mangoolsDifficulty ??
    (mapKdEntry
      ? {
          difficulty: mapKdEntry.keywordDifficulty,
          updatedAt: mapKdEntry.updatedAt,
          rankUpdatedAt: mapKdEntry.rankUpdatedAt,
          platform: mapKdEntry.platform,
          status: mapKdEntry.status,
          stale: mapKdEntry.stale,
        }
      : null);
  const effectiveKeywordDifficulty =
    row?.keywordDifficulty ?? effectiveMangoolsDifficulty?.difficulty ?? null;

  let status: string | undefined;
  if (params.pending) status = "Looking up exact keyword metrics…";
  else if (params.isError) status = "The metrics lookup failed. Try again.";
  else if (params.overview?.metricsStatus === "missing_from_provider") {
    status = "SE Ranking has no metrics for this exact keyword in this market.";
  } else if (params.overview?.metricsStatus === "budget_required") {
    status = "Keyword metrics require an approved SE Ranking credit budget.";
  } else if (params.overview?.metricsStatus === "unavailable") {
    status = "Exact keyword metrics are currently unavailable.";
  } else if (!params.overview) {
    status = "An uncached lookup uses 100 SE Ranking credits.";
  }

  return {
    row,
    effectiveMangoolsDifficulty,
    effectiveKeywordDifficulty,
    status,
  };
}

export function KeywordSeedOverview({
  controller,
}: {
  controller: KeywordResearchControllerState;
}) {
  const { marketMetrics, searchedKeyword, lastSearchLocationCode } = controller;
  const { seedQuery } = marketMetrics;
  // Hydrated overview: cached Mangools KD (exact scope) is merged in without
  // ever overwriting a non-null SE Ranking KD.
  const overview =
    controller.seedOverview ?? marketMetrics.seedQuery.data ?? null;
  const pending = seedQuery.isFetching;
  const {
    row,
    effectiveMangoolsDifficulty,
    effectiveKeywordDifficulty,
    status,
  } = resolveSeedDifficultyAndStatus({
    searchedKeyword,
    overview,
    pending,
    isError: seedQuery.isError,
    onDemandKdMap: controller.onDemandKdMap,
  });

  // Hydrate KGR independently from cached observations + matching table row
  // (0 credits, never requiring an uncached SE Ranking seed metrics request).
  const normalizedSeedKey = searchedKeyword
    .trim()
    .normalize("NFC")
    .toLowerCase();
  const matchingTableRow =
    (controller.rows ?? []).find(
      (item) =>
        item.keyword.trim().normalize("NFC").toLowerCase() ===
        normalizedSeedKey,
    ) ?? null;
  const effectiveKgr =
    row?.kgr ??
    matchingTableRow?.kgr ??
    controller.mergedKgrMap?.get(normalizedSeedKey) ??
    null;
  const effectiveKgrVolume =
    row?.searchVolume ??
    effectiveKgr?.monthlySearchVolume ??
    matchingTableRow?.searchVolume ??
    null;

  return (
    <section
      aria-labelledby="keyword-seed-title"
      className="rounded-xl border border-base-300 bg-base-100 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="keyword-seed-title" className="text-sm font-semibold">
            Exact keyword overview
          </h2>
          <p className="mt-1 text-xl font-semibold break-words">
            <bdi>{searchedKeyword}</bdi>
          </p>
          <p className="text-xs text-base-content/70">
            {LOCATIONS[lastSearchLocationCode]} · SE Ranking
            {overview?.fromCache ? " · cached" : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-sm btn-outline"
            onClick={() => controller.analyzeSerp(searchedKeyword)}
          >
            Analyze SERP
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={pending}
            onClick={() => void seedQuery.refetch({ cancelRefetch: false })}
          >
            {pending ? "Looking up metrics…" : "Get exact metrics"}
          </button>
        </div>
      </div>
      <dl
        className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
        data-testid="exact-keyword-metrics"
      >
        <div>
          <dt className="text-xs text-base-content/70">
            Monthly search volume
          </dt>
          <dd className="text-lg font-semibold tabular-nums">
            {formatNumber(row?.searchVolume ?? null)}
          </dd>
        </div>
        <SeedKdCell
          keywordDifficulty={effectiveKeywordDifficulty}
          mangoolsDifficulty={effectiveMangoolsDifficulty}
          onCalculateKd={() => controller.onCalculateKd(searchedKeyword)}
        />
        <KgrOverviewCard
          keyword={searchedKeyword}
          kgr={effectiveKgr}
          searchVolume={effectiveKgrVolume}
          onCheckKgr={() => {
            const candidateRow = row ?? matchingTableRow;
            controller.openCheckKgr(
              candidateRow
                ? [rowToKgrCandidate(candidateRow)]
                : [
                    {
                      keyword: searchedKeyword,
                      searchVolume: effectiveKgrVolume,
                      volumeSource:
                        effectiveKgr?.volumeProvenance?.source ?? null,
                      volumeObservedAt:
                        effectiveKgr?.volumeProvenance?.observedAt ?? null,
                    },
                  ],
            );
          }}
        />
        <div>
          <dt className="text-xs text-base-content/70">CPC</dt>
          <dd className="text-lg font-semibold tabular-nums">
            <SeedCpcRow row={row} />
          </dd>
        </div>
        <div>
          <dt className="text-xs text-base-content/70">Paid competition</dt>
          <dd className="text-lg font-semibold tabular-nums">
            {row?.competition?.toFixed(2) ?? "—"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-base-content/70">Search intent</dt>
          <dd className="mt-0.5">
            {row?.providerIntents?.length ? (
              <span className="capitalize">
                {row.providerIntents.join(", ")}
              </span>
            ) : (
              <IntentBadge intent={row?.intent ?? null} />
            )}
          </dd>
        </div>
      </dl>
      {status ? (
        <p className="mt-3 text-sm text-base-content/75" role="status">
          {status}
        </p>
      ) : null}
      {row && row.trend.length > 0 ? (
        <figure className="mt-4 max-w-2xl">
          <figcaption className="mb-1 text-xs font-medium">
            Monthly search volume trend
          </figcaption>
          <AreaTrendChart trend={row.trend} />
        </figure>
      ) : null}
    </section>
  );
}
