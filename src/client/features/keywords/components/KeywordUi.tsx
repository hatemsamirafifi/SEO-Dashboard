import type { KeywordResearchRow } from "@/types/keywords";
import { formatNumber, scoreTierClass } from "../utils";
import { IntentBadge } from "./IntentBadge";
export { SerpAnalysisCard } from "./SerpAnalysisCard";

export type { SortDir, SortField } from "./DisplayPrimitives";
export { HeaderHelpLabel, SortHeader } from "./DisplayPrimitives";
export { AreaTrendChart } from "./AreaTrendChart";

/**
 * Human-readable provenance for a converted primary CPC: original provider
 * amount + currency, exchange rate, FX source, rate freshness and optional
 * attribution. Returns null when no conversion data exists (legacy rows).
 */
export function cpcConversionTooltip(row: KeywordResearchRow): string | null {
  const conversion = row.currencyConversion;
  const provenance = conversion?.metrics.averageCpc;
  if (!provenance || provenance.conversionStatus === "identity") return null;
  const parts: string[] = [];
  parts.push(
    provenance.originalAmount !== null
      ? `Original: ${provenance.originalAmount} ${provenance.originalCurrency}`
      : `Original currency: ${provenance.originalCurrency}`,
  );
  if (
    provenance.convertedAmount !== null &&
    provenance.convertedCurrency !== null &&
    provenance.convertedCurrency !== provenance.originalCurrency
  ) {
    parts.push(
      `Displayed: ${provenance.convertedAmount} ${provenance.convertedCurrency}`,
    );
    if (provenance.exchangeRate !== null)
      parts.push(`Rate: ${provenance.exchangeRate}`);
  } else {
    parts.push("Conversion unavailable — original currency retained");
  }
  if (provenance.exchangeRateSource)
    parts.push(`FX source: ${provenance.exchangeRateSource}`);
  if (provenance.exchangeRateTimestamp) {
    parts.push(
      `Rate timestamp: ${provenance.exchangeRateTimestamp.slice(0, 10)}`,
    );
  }
  if (provenance.isExchangeRateStale) parts.push("(stale last-known rate)");
  if (provenance.attributionLabel) parts.push(provenance.attributionLabel);
  return parts.join(" · ");
}

export function OverviewStats({ keyword }: { keyword: KeywordResearchRow }) {
  return (
    <div className="shrink-0 bg-base-100 border border-base-300 rounded-xl px-4 py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 min-h-[48px]">
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <span
          className="font-bold text-base whitespace-normal break-words"
          title={keyword.keyword}
        >
          {keyword.keyword}
        </span>
        {keyword.matchType === "exact" ? (
          <span className="badge badge-success badge-outline badge-xs shrink-0">
            Exact match
          </span>
        ) : keyword.matchType ? (
          <span className="badge badge-ghost badge-xs shrink-0">
            Related suggestion
          </span>
        ) : null}
        <ScoreBadge value={keyword.keywordDifficulty} />
      </div>

      <div className="hidden sm:block w-px h-6 bg-base-300 shrink-0" />

      <div className="flex items-center gap-4 text-sm flex-wrap shrink-0">
        <div className="flex items-center gap-1.5">
          <span className="text-base-content/50">Vol</span>
          <span
            className="font-semibold tabular-nums"
            title={
              keyword.searchVolume == null
                ? "Search volume not reported by provider"
                : undefined
            }
          >
            {keyword.searchVolume == null
              ? "Unavailable"
              : formatNumber(keyword.searchVolume)}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-base-content/50">CPC</span>
          <span
            className="font-semibold tabular-nums"
            title={cpcConversionTooltip(keyword) ?? undefined}
          >
            {keyword.cpc == null
              ? "—"
              : keyword.cpcCurrencyCode === undefined
                ? `$${keyword.cpc.toFixed(2)}`
                : [keyword.cpc.toFixed(2), keyword.cpcCurrencyCode]
                    .filter(Boolean)
                    .join(" ")}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-base-content/50">Comp</span>
          <span className="font-semibold tabular-nums">
            {keyword.competition == null ? "—" : keyword.competition.toFixed(2)}
          </span>
        </div>
        <IntentBadge intent={keyword.intent} />
      </div>
    </div>
  );
}

function ScoreBadge({ value }: { value: number | null }) {
  if (value == null) return null;

  const tierClass = scoreTierClass(value);

  return (
    <span
      className={`score-badge ${tierClass} inline-flex items-center justify-center rounded-full size-6 text-[10px] font-semibold`}
    >
      {value}
    </span>
  );
}
