import { RefreshCw } from "lucide-react";
import {
  formatKgrDisplay,
  type KeywordKgrData,
  type KgrStatus,
} from "@/shared/kgr";
import { normalizeVolumeProviderDisplay } from "@/shared/kgr-volume-provenance";

type Props = {
  kgr?: KeywordKgrData | null;
  keyword: string;
  onCheckKgr?: () => void;
};

export function getKgrStatusLabel(
  kgr: KeywordKgrData | null | undefined,
): string {
  if (!kgr || kgr.status === "NOT_CHECKED") return "Not checked";
  if (kgr.status === "AVAILABLE" && kgr.classification) {
    if (kgr.classification === "GOLDEN") return "Golden";
    if (kgr.classification === "MODERATE") return "Moderate";
    return "High comp.";
  }
  const labels: Record<KgrStatus, string> = {
    AVAILABLE: "Available",
    NOT_CHECKED: "Not checked",
    MISSING_VOLUME: "No vol",
    ZERO_VOLUME: "Vol 0",
    INVALID_VOLUME: "Bad vol",
    OUTSIDE_TRADITIONAL_RANGE: "Vol > 250",
    MISSING_ALLINTITLE_COUNT: "No count",
    INVALID_COUNT: "Bad count",
    UNVERIFIED_COUNT: "Unverified",
    QUERY_MISMATCH: "Query mismatch",
    MARKET_MISMATCH: "Market mismatch",
    STALE: "Stale",
    PROVIDER_DISABLED: "Disabled",
    AUTH_REQUIRED: "Auth req.",
    BUDGET_EXHAUSTED: "Budget cap",
    BILLING_UNCERTAIN: "Billing hold",
    RATE_LIMITED: "Rate limit",
    PROVIDER_ERROR: "Error",
  };
  return labels[kgr.status] ?? kgr.status;
}

export function buildKgrTooltip(
  keyword: string,
  kgr: KeywordKgrData | null | undefined,
): string {
  if (!kgr || kgr.status === "NOT_CHECKED") {
    return `${keyword}: KGR not checked yet. Click to inspect eligibility or preview an allintitle check (estimated heuristic, not a Google ranking factor).`;
  }
  const parts: string[] = [];
  if (kgr.status === "AVAILABLE" && kgr.kgr != null) {
    const ratio = formatKgrDisplay(kgr.kgr) ?? String(kgr.kgr);
    parts.push(`KGR ${ratio} (${kgr.classification})`);
    parts.push(
      `Formula: ${kgr.allintitleCount ?? "?"} allintitle / ${kgr.monthlySearchVolume ?? "?"} monthly volume`,
    );
  } else {
    parts.push(`KGR status: ${kgr.status}`);
    if (kgr.reason) parts.push(kgr.reason);
    if (kgr.allintitleCount != null) {
      parts.push(`Allintitle: ${kgr.allintitleCount}`);
    }
    if (kgr.monthlySearchVolume != null) {
      parts.push(`Volume: ${kgr.monthlySearchVolume}`);
    }
  }
  if (kgr.countProvenance) {
    parts.push(`Count provider: ${kgr.countProvenance.provider}`);
    parts.push(`Confidence: ${kgr.confidence}`);
    if (kgr.countProvenance.observedAt) {
      parts.push(`Count observed: ${kgr.countProvenance.observedAt}`);
    }
  }
  if (kgr.volumeProvenance) {
    // Storage locations (e.g. the keyword_metrics table) are never displayed
    // as providers — show the verified upstream provider or UNKNOWN.
    const volumeProviderDisplay = normalizeVolumeProviderDisplay(
      kgr.volumeProvenance.source,
      { hasVolume: kgr.monthlySearchVolume != null },
    );
    parts.push(
      `Volume provider: ${volumeProviderDisplay || "unknown"} (freshness: ${kgr.volumeProvenance.freshness})`,
    );
    if (kgr.volumeProvenance.observedAt) {
      parts.push(`Volume observed: ${kgr.volumeProvenance.observedAt}`);
    }
  }
  if (kgr.cacheStatus || kgr.isStale) {
    parts.push(`Cache: ${kgr.isStale ? "stale" : kgr.cacheStatus}`);
  }
  if (kgr.isStale) {
    parts.push(
      "Stale warning: observation is past its cache TTL; last valid count preserved.",
    );
  }
  parts.push(
    "Estimated SEO opportunity heuristic, not a Google ranking factor.",
  );
  return parts.join(" · ");
}

function getBadgeClassName(kgr: KeywordKgrData): string {
  if (kgr.status === "AVAILABLE") {
    if (kgr.classification === "GOLDEN") {
      return "badge-success text-success-content";
    }
    if (kgr.classification === "MODERATE") {
      return "badge-warning text-warning-content";
    }
    if (kgr.classification === "HIGH_COMPETITION") {
      return "badge-error text-error-content";
    }
  }
  if (
    kgr.status === "UNVERIFIED_COUNT" ||
    kgr.status === "STALE" ||
    kgr.status === "QUERY_MISMATCH" ||
    kgr.status === "MARKET_MISMATCH" ||
    kgr.status === "BILLING_UNCERTAIN"
  ) {
    return "badge-warning badge-outline";
  }
  return "badge-ghost text-base-content/70";
}

export function KgrCell({ kgr, keyword, onCheckKgr }: Props) {
  const tooltip = buildKgrTooltip(keyword, kgr);

  if (!kgr || kgr.status === "NOT_CHECKED") {
    return (
      <div
        className="inline-flex items-center justify-end gap-1 whitespace-nowrap"
        data-testid="keyword-kgr-cell"
        data-kgr-status="NOT_CHECKED"
      >
        <span className="text-base-content/45" title={tooltip}>
          —
        </span>
        {onCheckKgr ? (
          <button
            type="button"
            className="btn btn-ghost btn-xs h-5 min-h-0 px-1.5 text-[11px] font-normal text-primary"
            title={tooltip}
            aria-label={`Check KGR for ${keyword}`}
            onClick={(event) => {
              event.stopPropagation();
              onCheckKgr();
            }}
          >
            Check
          </button>
        ) : null}
      </div>
    );
  }

  if (kgr.status === "AVAILABLE" && kgr.kgr != null) {
    const formatted = kgr.roundedKgr ?? formatKgrDisplay(kgr.kgr) ?? "—";
    return (
      <div
        className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap"
        data-testid="keyword-kgr-cell"
        data-kgr-status={kgr.status}
        data-kgr-classification={kgr.classification ?? ""}
        title={tooltip}
      >
        <span
          className={`badge badge-xs gap-1 px-1.5 font-medium ${getBadgeClassName(kgr)}`}
        >
          <bdi dir="ltr" className="tabular-nums font-semibold">
            {formatted}
          </bdi>
          <span>{getKgrStatusLabel(kgr)}</span>
        </span>
        {kgr.isStale ? (
          <span
            className="text-[10px] text-warning"
            title="Cached allintitle count is stale"
          >
            stale
          </span>
        ) : null}
        {onCheckKgr ? (
          <button
            type="button"
            className="btn btn-ghost btn-xs h-5 min-h-0 px-1 text-base-content/50 hover:text-primary"
            title={`Refresh KGR for ${keyword}`}
            aria-label={`Refresh KGR for ${keyword}`}
            onClick={(event) => {
              event.stopPropagation();
              onCheckKgr();
            }}
          >
            <RefreshCw className="size-3" />
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="inline-flex items-center justify-end gap-1 whitespace-nowrap"
      data-testid="keyword-kgr-cell"
      data-kgr-status={kgr.status}
      title={tooltip}
    >
      <span className={`badge badge-xs ${getBadgeClassName(kgr)}`}>
        {getKgrStatusLabel(kgr)}
      </span>
      {onCheckKgr && kgr.status !== "OUTSIDE_TRADITIONAL_RANGE" ? (
        <button
          type="button"
          className="btn btn-ghost btn-xs h-5 min-h-0 px-1 text-base-content/50 hover:text-primary"
          title={`Check KGR for ${keyword}`}
          aria-label={`Check KGR for ${keyword}`}
          onClick={(event) => {
            event.stopPropagation();
            onCheckKgr();
          }}
        >
          <RefreshCw className="size-3" />
        </button>
      ) : null}
    </div>
  );
}
