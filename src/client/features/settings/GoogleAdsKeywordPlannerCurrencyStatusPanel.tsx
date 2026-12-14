import { Coins } from "lucide-react";
import type { KeywordPlannerSettingsView } from "@/server/features/settings/services/GoogleAdsKeywordPlannerSettingsService";

/**
 * STRICTLY read-only FX status panel for the independent SEO currency engine:
 * zero live calls are ever issued by rendering this. Shows the display
 * policy, the cached-snapshot status badge, the last rate update, full
 * provenance summary and the required attribution link for open_er_api.
 */

export function PlannerCurrencyStatusPanel(props: {
  currencySettings: KeywordPlannerSettingsView["currencySettings"] | null;
  exchangeRateStatus: KeywordPlannerSettingsView["exchangeRateStatus"] | null;
}) {
  const status = props.exchangeRateStatus?.status ?? "not_configured";
  const statusBadge =
    status === "fresh"
      ? "badge-success"
      : status === "stale"
        ? "badge-warning"
        : status === "unavailable"
          ? "badge-error"
          : "badge-ghost";
  const requiresAttribution =
    props.currencySettings?.exchangeRateProvider === "open_er_api" &&
    props.exchangeRateStatus?.attributionUrl;
  return (
    <div
      className="rounded-lg border border-base-200 bg-base-200/30 p-3 space-y-2"
      data-testid="gakp-currency-status-panel"
    >
      <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
        <Coins className="size-3.5 text-primary" />
        Display Currency Conversion (cached FX)
        <span
          className={`badge badge-xs ${statusBadge}`}
          data-testid="gakp-exchange-status-badge"
        >
          {status}
        </span>
      </h4>
      {props.currencySettings && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
          <span>
            Mode: <strong>{props.currencySettings.currencyMode}</strong>
          </span>
          {props.currencySettings.customDisplayCurrency && (
            <span>
              Custom display:{" "}
              <strong>{props.currencySettings.customDisplayCurrency}</strong>
            </span>
          )}
          <span>
            Provider:{" "}
            <strong className="font-mono">
              {props.currencySettings.exchangeRateProvider}
            </strong>
          </span>
          <span className="tabular-nums">
            TTL:{" "}
            <strong>
              {Math.round(
                props.currencySettings.exchangeRateCacheTtlSeconds / 3600,
              )}
              h
            </strong>{" "}
            ·{" "}
            <strong>
              {props.exchangeRateStatus?.cacheTtlSeconds ??
                props.currencySettings.exchangeRateCacheTtlSeconds}
              s
            </strong>
          </span>
        </div>
      )}
      <div className="text-[11px] space-y-0.5">
        <span className="block text-base-content/60">Last rate update</span>
        <span>
          {props.exchangeRateStatus?.lastRateUpdate ? (
            new Date(props.exchangeRateStatus.lastRateUpdate).toLocaleString()
          ) : (
            <span className="text-base-content/50">no cached snapshot</span>
          )}
        </span>
      </div>
      <p className="text-[10px] text-base-content/60 leading-snug">
        {props.exchangeRateStatus?.provenanceSummary ??
          "Exchange rate status will appear here after saving; it is read strictly from the durable cache (zero live FX calls)."}
      </p>
      {requiresAttribution && (
        <p className="text-[10px] text-base-content/60">
          Rates By{" "}
          <a
            className="link link-primary"
            href={
              props.exchangeRateStatus?.attributionUrl ??
              "https://www.exchangerate-api.com"
            }
            target="_blank"
            rel="noreferrer"
            data-testid="gakp-exchange-attribution-link"
          >
            {"Rates By Exchange Rate API"}
          </a>
        </p>
      )}
    </div>
  );
}
