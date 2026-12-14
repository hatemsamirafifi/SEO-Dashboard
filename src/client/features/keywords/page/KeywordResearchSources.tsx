import type { KeywordResearchControllerState } from "./types";
import type { KeywordResearchRow } from "@/types/keywords";
import { hasKeywordMarketMetrics } from "@/client/features/keywords/utils";
import {
  KEYWORD_SOURCE_LABELS,
  KEYWORD_SOURCE_STATUS_LABELS,
} from "@/shared/keyword-research-sources";
import type { ResearchDiagnostics } from "@/server/features/keywords/services/research/research";

export function KeywordRowSources({ row }: { row: KeywordResearchRow }) {
  if (!row.attribution?.length) return null;
  return (
    <div
      className="flex flex-wrap gap-x-2 text-xs text-base-content/70"
      data-testid="keyword-row-sources"
    >
      <span className="font-medium">
        {hasKeywordMarketMetrics(row) ? "Market metrics" : "Unmeasured idea"}
      </span>
      {row.attribution.map(
        ({ source, observedAt, cacheStatus, sitePerformance }) => (
          <span
            key={source}
            title={observedAt ? `${cacheStatus} · ${observedAt}` : cacheStatus}
          >
            {KEYWORD_SOURCE_LABELS[source]}
            {sitePerformance?.impressions != null && (
              <>
                {" "}
                · {sitePerformance.impressions.toLocaleString()} site
                impressions
              </>
            )}
          </span>
        ),
      )}
    </div>
  );
}

export function KeywordResearchSources({
  diagnostics,
}: {
  diagnostics?: ResearchDiagnostics;
}) {
  if (!diagnostics?.coverage) return null;
  const { sourceAttempts, servingProviders, coverage } = diagnostics;
  return (
    <details
      className="shrink-0 rounded-lg border border-base-300 bg-base-100 px-3 py-2 text-sm"
      open={coverage === "empty"}
    >
      <summary className="cursor-pointer font-medium">
        {coverage === "partial" ? "Partial results · " : ""}Keyword sources
        {servingProviders?.length
          ? ` · ${servingProviders.map((source) => KEYWORD_SOURCE_LABELS[source]).join(", ")}`
          : ""}
      </summary>
      <ul className="mt-2 space-y-1 text-base-content/80">
        {sourceAttempts.map(
          ({ source, provider, status, rowCount, reason, fromCache }) =>
            provider && status ? (
              <li key={source}>
                {KEYWORD_SOURCE_LABELS[provider]}
                {provider === "seranking" ? ` (${source})` : ""}
                {" · "}
                {KEYWORD_SOURCE_STATUS_LABELS[status]}
                {rowCount > 0 ? ` (${rowCount})` : ""}
                {fromCache ? " · cached" : ""}
                {reason ? ` · ${reason}` : ""}
              </li>
            ) : null,
        )}
      </ul>
      {servingProviders?.includes("gsc") && (
        <p className="mt-2 text-base-content/70">
          Search Console impressions count how often this property appeared in
          Google Search in the selected country.
        </p>
      )}
    </details>
  );
}

export function KeywordDiscoveryControls({
  controller,
}: {
  controller: KeywordResearchControllerState;
}) {
  const { marketMetrics, measuredCount, rows } = controller;
  const status = marketMetrics.enrichmentData?.status;
  let message: string | undefined;
  if (marketMetrics.enrichmentFailed || status === "unavailable") {
    message = "Candidate metrics are currently unavailable.";
  } else if (status === "budget_required") {
    message = "Enrichment requires an approved SE Ranking credit budget.";
  } else if (status === "missing_from_provider") {
    message = "SE Ranking had no metrics for these candidates in this market.";
  } else if (status === "available") {
    message = `${marketMetrics.enrichmentData?.rows.length ?? 0} candidates received SE Ranking metrics.`;
  }
  return (
    <section
      aria-label="Discovered keyword controls"
      className="flex flex-wrap items-end justify-between gap-3"
    >
      <div>
        <h2 className="text-lg font-semibold">Discovered keywords</h2>
        <p className="text-sm text-base-content/70">
          {measuredCount} with market metrics · {rows.length - measuredCount}{" "}
          unmeasured
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="checkbox checkbox-sm"
            checked={controller.measuredOnly}
            onChange={(event) =>
              controller.setMeasuredOnly(event.target.checked)
            }
          />
          With market metrics only
        </label>
        {marketMetrics.candidateCount > 0 ? (
          <button
            type="button"
            className="btn btn-sm btn-outline"
            title="Up to 100 SE Ranking credits per lookup"
            onClick={marketMetrics.enrich}
            disabled={marketMetrics.enriching}
          >
            {marketMetrics.enriching
              ? "Looking up metrics…"
              : `Get metrics for ${marketMetrics.candidateCount} ${marketMetrics.candidateCount === 1 ? "idea" : "ideas"}`}
          </button>
        ) : null}
      </div>
      {message ? (
        <p className="w-full text-sm text-base-content/75" role="status">
          {message}
        </p>
      ) : null}
    </section>
  );
}
