import { Scale } from "lucide-react";
import { formatNumber } from "@/client/features/keywords/utils";
import { formatKgrDisplay, type KeywordKgrData } from "@/shared/kgr";
import { normalizeVolumeProviderDisplay } from "@/shared/kgr-volume-provenance";
import type { KeywordResearchRow } from "@/types/keywords";
import { buildKgrTooltip, getKgrStatusLabel } from "./KgrCell";

export type KgrCheckCandidate = {
  keyword: string;
  searchVolume: number | null;
  volumeSource?: string | null;
  volumeObservedAt?: string | null;
};

export function rowToKgrCandidate(row: KeywordResearchRow): KgrCheckCandidate {
  return {
    keyword: row.keyword,
    searchVolume: row.searchVolume ?? null,
    volumeSource:
      row.attribution?.[0]?.source ?? row.kgr?.volumeProvenance?.source ?? null,
    volumeObservedAt: row.kgr?.volumeProvenance?.observedAt ?? null,
  };
}

type Props = {
  keyword: string;
  kgr?: KeywordKgrData | null;
  searchVolume: number | null;
  onCheckKgr: () => void;
};

function formatObservedShort(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function getOverviewBadgeClass(
  kgr: KeywordKgrData | null | undefined,
  hasRatio: boolean,
): string {
  if (hasRatio && kgr) {
    if (kgr.classification === "GOLDEN") return "badge-success";
    if (kgr.classification === "MODERATE") return "badge-warning";
    if (kgr.classification === "HIGH_COMPETITION") return "badge-error";
  } else if (
    kgr?.status === "UNVERIFIED_COUNT" ||
    kgr?.status === "STALE" ||
    kgr?.status === "BILLING_UNCERTAIN"
  ) {
    return "badge-warning badge-outline";
  }
  return "badge-ghost";
}

/** One-line volume provenance summary (source · freshness · observed). */
function formatVolumeProvenanceLine(
  kgr: KeywordKgrData | null | undefined,
): string | null {
  const provenance = kgr?.volumeProvenance;
  if (!provenance) return null;
  const observedText = formatObservedShort(provenance.observedAt);
  // Storage locations (e.g. the keyword_metrics table) are never displayed as
  // providers — show the verified upstream provider or UNKNOWN.
  const providerDisplay = normalizeVolumeProviderDisplay(provenance.source, {
    hasVolume: kgr?.monthlySearchVolume != null,
  });
  return [
    `volume: ${providerDisplay || "unknown"}`,
    provenance.freshness,
    observedText ? `observed ${observedText}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function KgrOverviewCard({
  keyword,
  kgr,
  searchVolume,
  onCheckKgr,
}: Props) {
  const hasRatio = kgr?.status === "AVAILABLE" && kgr.kgr != null;
  const formattedRatio = hasRatio
    ? (kgr.roundedKgr ?? formatKgrDisplay(kgr.kgr))
    : null;
  const statusLabel = getKgrStatusLabel(kgr);
  const observedText = formatObservedShort(kgr?.countProvenance?.observedAt);
  const volumeLine = formatVolumeProvenanceLine(kgr);
  // Explicit cache freshness: a stale observation wins over any stored hit.
  const cacheLabel = kgr?.isStale ? "stale" : kgr?.cacheStatus;
  const canRefresh = Boolean(kgr && kgr.status !== "NOT_CHECKED");
  const badgeClass = getOverviewBadgeClass(kgr, hasRatio);

  return (
    <div
      data-testid="exact-keyword-kgr-cell"
      className="min-w-0 space-y-1"
      title={buildKgrTooltip(keyword, kgr)}
    >
      <dt className="text-xs text-base-content/70 flex items-center gap-1">
        <Scale className="size-3 shrink-0 text-base-content/60" />
        <span>Keyword Golden Ratio (KGR)</span>
      </dt>
      <dd className="text-lg font-semibold tabular-nums">
        {hasRatio && formattedRatio ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <bdi dir="ltr" className="tabular-nums">
              {formattedRatio}
            </bdi>
            <span className={`badge badge-xs ${badgeClass}`}>
              {statusLabel}
            </span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`badge badge-sm ${badgeClass}`}>
              {statusLabel}
            </span>
          </div>
        )}
      </dd>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-base-content/60">
        {kgr?.allintitleCount != null ? (
          <span>
            allintitle:{" "}
            <bdi dir="ltr" className="tabular-nums font-medium">
              {formatNumber(kgr.allintitleCount)}
            </bdi>
          </span>
        ) : null}
        {kgr?.countProvenance ? (
          <span>
            {kgr.countProvenance.provider} · {kgr.confidence} conf.
            {kgr.isStale ? " (stale)" : ""}
          </span>
        ) : searchVolume != null && searchVolume > 250 ? (
          <span>Volume &gt; 250 (outside traditional KGR)</span>
        ) : (
          <span>allintitle ÷ volume</span>
        )}
        {observedText ? <span>· observed {observedText}</span> : null}
        {volumeLine ? <span>{volumeLine}</span> : null}
        {cacheLabel ? <span>cache: {cacheLabel}</span> : null}
        <button
          type="button"
          className="btn btn-ghost btn-xs h-5 min-h-0 px-1.5 text-primary font-normal"
          onClick={onCheckKgr}
        >
          {canRefresh ? "Refresh KGR" : "Check KGR"}
        </button>
      </div>
      <p className="text-[10px] text-base-content/50">
        Estimated opportunity heuristic (not a Google ranking factor). Separate
        from KD.
      </p>
    </div>
  );
}
