import { Info } from "lucide-react";
import type { UnifiedKeywordItem } from "@/server/features/keywords/services/research/unified-discovery";
import type {
  KeywordCurrencyConversion,
  KeywordMonetaryConversionProvenance,
  KeywordGoogleAdsPlannerMetrics,
  KeywordOpportunitySource,
  KeywordResearchRow,
} from "@/types/keywords";

export type SerperProvenanceData = {
  metricSources: {
    searchVolume: string | null;
    keywordDifficulty: string | null;
    cpc: string | null;
  };
  googleAdsMetrics: KeywordGoogleAdsPlannerMetrics | null;
  /** Additive: display-currency conversion provenance (SEO currency engine). */
  currencyConversion: KeywordCurrencyConversion | null;
  attributions: Array<{
    source: KeywordOpportunitySource;
    observedAt: string | null;
    cacheStatus: string;
    confidence: string;
  }>;
  discoveryModes: string[];
  competitorBestPosition: number | null;
  projectPosition: number | null;
};

/** Pure provenance extraction shared by the desktop table and mobile cards. */
export function getRowProvenance(
  row: UnifiedKeywordItem | KeywordResearchRow,
): SerperProvenanceData {
  const unified = "projectRelevanceCategory" in row ? row : null;
  return {
    metricSources: unified
      ? unified.metricSources
      : { searchVolume: null, keywordDifficulty: null, cpc: null },
    googleAdsMetrics: unified?.googleAdsMetrics ?? null,
    currencyConversion:
      row.currencyConversion ??
      unified?.googleAdsMetrics?.currencyConversion ??
      null,
    attributions: (row.attribution ?? []).map((attr) => ({
      source: attr.source,
      observedAt: attr.observedAt,
      cacheStatus: attr.cacheStatus,
      confidence: attr.confidence,
    })),
    discoveryModes: unified?.discoveryModes ?? [],
    competitorBestPosition: unified?.competitorBestPosition ?? null,
    projectPosition: unified?.projectPosition ?? null,
  };
}

export function hasProvenanceData(data: SerperProvenanceData): boolean {
  return (
    data.metricSources.searchVolume !== null ||
    data.metricSources.keywordDifficulty !== null ||
    data.metricSources.cpc !== null ||
    data.googleAdsMetrics !== null ||
    data.currencyConversion !== null ||
    data.attributions.length > 0 ||
    data.discoveryModes.length > 0
  );
}

/** Currency attribution line for provenance (e.g. ExchangeRate-API Open Access). */
function CurrencyAttribution({
  provenance,
}: {
  provenance: KeywordMonetaryConversionProvenance;
}) {
  if (!provenance.attributionLabel || !provenance.attributionUrl) return null;
  return (
    <a
      className="link link-primary"
      href={provenance.attributionUrl}
      target="_blank"
      rel="noreferrer"
    >
      {provenance.attributionLabel}
    </a>
  );
}

/** Original + converted values for one monetary metric (display-only). */
function ConvertedMetricLines({
  label,
  provenance,
}: {
  label: string;
  provenance: KeywordMonetaryConversionProvenance | null;
}) {
  if (!provenance) return null;
  const original =
    provenance.originalAmount !== null
      ? `${provenance.originalAmount} ${provenance.originalCurrency}`
      : `null (${provenance.originalCurrency})`;
  const converted =
    provenance.convertedCurrency === null ||
    provenance.convertedCurrency === provenance.originalCurrency
      ? null
      : `${provenance.convertedAmount ?? "—"} ${provenance.convertedCurrency}`;
  const statusBits = [
    provenance.conversionStatus,
    provenance.isExchangeRateStale ? "stale" : null,
    provenance.exchangeRate !== null ? `rate ${provenance.exchangeRate}` : null,
    provenance.exchangeRateSource != null
      ? provenance.exchangeRateSource
      : null,
    provenance.exchangeRateTimestamp != null
      ? provenance.exchangeRateTimestamp.slice(0, 10)
      : null,
  ].filter((bit): bit is string => bit !== null && bit.length > 0);
  return (
    <div>
      {label}:{" "}
      <span className="font-mono">
        {converted === null ? original : `${converted} (original ${original})`}
      </span>
      {" · "}
      <span className="font-mono">{statusBits.join(" · ")}</span>
      <CurrencyAttribution provenance={provenance} />
    </div>
  );
}

function formatObservedAt(observedAt: string | null): string {
  if (!observedAt) return "—";
  const parsed = new Date(observedAt);
  return Number.isNaN(parsed.getTime())
    ? observedAt
    : parsed.toLocaleDateString();
}

export function SerperProvenanceDetails({
  data,
  keyword,
  fromCache,
  fetchedAt,
}: {
  data: SerperProvenanceData;
  keyword: string;
  fromCache?: boolean;
  fetchedAt?: string | null;
}) {
  const hasData = hasProvenanceData(data);
  return (
    <details
      className="group rounded-md"
      data-testid={`serper-provenance-${keyword}`}
    >
      <summary
        aria-label={`Metric provenance for ${keyword}`}
        title="Metric provenance (sources & cached observations)"
        className="inline-flex cursor-pointer select-none items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-base-content/60 hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
      >
        <Info className="size-3" aria-hidden="true" />
        Provenance
      </summary>
      <div
        className="mt-1.5 space-y-1.5 rounded-md border border-base-200 bg-base-200/40 p-2 text-[10px] leading-4 text-start"
        data-testid="serper-provenance-details"
      >
        {!hasData && (
          <div className="text-base-content/50">
            No provider attribution recorded yet.
          </div>
        )}
        <div className="font-semibold text-base-content/70">Metric sources</div>
        <ul className="ms-3 list-disc space-y-0.5">
          <li>
            Volume:{" "}
            <span className="font-mono">
              {data.metricSources.searchVolume ?? "—"}
            </span>
          </li>
          <li>
            KD:{" "}
            <span className="font-mono">
              {data.metricSources.keywordDifficulty ?? "—"}
            </span>
          </li>
          <li>
            CPC:{" "}
            <span className="font-mono">{data.metricSources.cpc ?? "—"}</span>
          </li>
        </ul>
        <div className="font-semibold text-base-content/70">Attribution</div>
        {data.attributions.length === 0 ? (
          <div className="ms-3 text-base-content/50">No attribution rows.</div>
        ) : (
          <ul className="ms-3 list-disc space-y-0.5">
            {data.attributions.map((attr, index) => (
              <li key={`${attr.source}-${index}`}>
                {`${attr.source} · ${attr.cacheStatus} · ${attr.confidence} · ${formatObservedAt(attr.observedAt)}`}
              </li>
            ))}
          </ul>
        )}
        {data.discoveryModes.length > 0 && (
          <div>
            <span className="font-semibold text-base-content/70">
              Discovery modes:{" "}
            </span>
            <span className="font-mono">{data.discoveryModes.join(", ")}</span>
          </div>
        )}
        {(data.competitorBestPosition !== null ||
          data.projectPosition !== null) && (
          <div className="flex flex-wrap gap-2 pt-0.5">
            <span>
              Competitor best:{" "}
              <span className="font-mono">
                {data.competitorBestPosition ?? "—"}
              </span>
            </span>
            <span>
              Project position:{" "}
              <span className="font-mono">{data.projectPosition ?? "—"}</span>
            </span>
          </div>
        )}
        {(fromCache !== undefined || fetchedAt !== undefined) && (
          <div className="border-t border-base-200 pt-1 text-base-content/60">
            {`${data.attributions.map((attr) => attr.source).join(" + ") || "serper"} · ${fromCache ? "Cached" : "Observed"}${fetchedAt ? ` · ${new Date(fetchedAt).toLocaleDateString()}` : ""}`}
          </div>
        )}
        {data.googleAdsMetrics && (
          <div className="border-t border-base-200 pt-1 space-y-0.5">
            <div className="font-semibold text-base-content/70">
              Google Ads Planner (stored)
            </div>
            <div>
              Avg monthly searches:{" "}
              <span className="font-mono">
                {data.googleAdsMetrics.avgMonthlySearches ?? "—"}
              </span>
              {data.googleAdsMetrics.sharedEstimate && (
                <span className="ms-1 text-warning">
                  (shared close-variant estimate · canonical:{" "}
                  {data.googleAdsMetrics.canonicalConcept ?? "—"})
                </span>
              )}
            </div>
            <div>
              Ad competition:{" "}
              <span className="font-mono">
                {data.googleAdsMetrics.competition ?? "—"} (
                {data.googleAdsMetrics.competitionIndex ?? "—"})
              </span>
            </div>
          </div>
        )}
        {data.currencyConversion && (
          <div
            className="border-t border-base-200 pt-1 space-y-0.5"
            data-testid="serper-currency-conversion"
          >
            <div className="font-semibold text-base-content/70">
              Currency conversion (
              {data.currencyConversion.targetMarket ?? "market"} · source{" "}
              {data.currencyConversion.sourceCurrencyCode} · display{" "}
              {data.currencyConversion.displayCurrencyCode ??
                data.currencyConversion.sourceCurrencyCode}
              )
            </div>
            <ConvertedMetricLines
              label="Avg CPC"
              provenance={data.currencyConversion.metrics.averageCpc}
            />
            <ConvertedMetricLines
              label="Top-of-page bid (low)"
              provenance={data.currencyConversion.metrics.lowTopOfPageBid}
            />
            <ConvertedMetricLines
              label="Top-of-page bid (high)"
              provenance={data.currencyConversion.metrics.highTopOfPageBid}
            />
            {data.currencyConversion.warning && (
              <div className="text-warning">
                {data.currencyConversion.warning}
              </div>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
