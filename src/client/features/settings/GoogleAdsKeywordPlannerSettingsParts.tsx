import { Gauge, Loader2, ShieldAlert, ShieldCheck } from "lucide-react";
import type { KeywordPlannerSettingsView } from "@/server/features/settings/services/GoogleAdsKeywordPlannerSettingsService";
import type { KeywordPlannerVerificationResult } from "@/server/features/settings/services/GoogleAdsKeywordPlannerConnection";
import type { KeywordPlannerUsageEvent } from "@/server/lib/google-ads-keyword-planner/types";

/** Presentational parts of the shared Keyword Planner settings card. All
 *  values shown here come from the strictly read-only settings view. */

export function PlannerEnvBadge({
  envEnabled,
}: {
  envEnabled: boolean | undefined;
}) {
  return (
    <span
      className={`badge badge-sm whitespace-nowrap ${
        envEnabled ? "badge-success" : "badge-error"
      }`}
      title="Independent organization-wide environment kill switch. Legacy GOOGLE_ADS_ENABLED is never read by this provider."
      data-testid="gakp-env-badge"
    >
      {envEnabled
        ? "GOOGLE_ADS_KEYWORD_PLANNER_ENABLED=true (Enabled)"
        : "GOOGLE_ADS_KEYWORD_PLANNER_ENABLED=false (Disabled)"}
    </span>
  );
}

export function PlannerReadinessBlockers({
  readinessBlockers,
}: {
  readinessBlockers: KeywordPlannerSettingsView["readinessBlockers"];
}) {
  return (
    <div
      className="rounded-lg border border-base-200 bg-base-200/30 p-3 space-y-1.5"
      data-testid="gakp-readiness-blockers"
    >
      <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
        <ShieldAlert className="size-3.5 text-warning" />
        Readiness Blockers
      </h4>
      {readinessBlockers.length === 0 ? (
        <p className="text-[11px] text-success">
          No blockers — the shared provider is fully configured for Keyword
          Research.
        </p>
      ) : (
        <ul className="space-y-1">
          {readinessBlockers.map((blocker) => (
            <li key={blocker.code} className="text-[11px] leading-snug">
              <span className="badge badge-xs badge-warning badge-outline font-mono mr-1.5">
                {blocker.code}
              </span>
              <span className="text-base-content/80">{blocker.message}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[10px] text-base-content/50">
        Individual projects (e.g. SMS) do NOT need their own Google Ads
        advertising connection for Keyword Research. Legacy Google Ads campaign
        analytics settings remain separate and untouched.
      </p>
    </div>
  );
}

function SpendBlock({
  label,
  used,
  uncertain,
  reserved,
  remaining,
}: {
  label: string;
  used: number;
  uncertain: number;
  reserved: number;
  remaining: number | null;
}) {
  return (
    <div className="rounded bg-base-100 p-2 shadow-xs space-y-0.5">
      <span className="block text-[10px] text-base-content/60">{label}</span>
      <span className="text-sm font-bold tabular-nums block text-primary">
        {remaining === null ? "∞" : remaining} remaining
      </span>
      <span className="block text-[10px] text-base-content/60 tabular-nums">
        {used} used · {uncertain} uncertain · {reserved} reserved
      </span>
    </div>
  );
}

/** Durable operation accounting: physical Google Ads API operations, never
 *  invented "credits". Shared by every project of the organization. */
export function PlannerOperationsPanel({
  spend,
  cloudProjectSpend,
  cloudProjectQuotaNote,
}: {
  spend: KeywordPlannerSettingsView["spend"];
  cloudProjectSpend?: KeywordPlannerSettingsView["cloudProjectSpend"];
  cloudProjectQuotaNote?: string;
}) {
  return (
    <div
      className="rounded-lg border border-base-200 bg-base-200/40 p-3 space-y-2"
      data-testid="gakp-operations-panel"
    >
      <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
        <Gauge className="size-3.5 text-primary" />
        Durable Operation Accounting
        <span className="badge badge-xs badge-ghost">API Operations</span>
      </h4>
      {spend ? (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2 text-center">
            <SpendBlock
              label="Daily (shared account)"
              used={spend.dailyUsed}
              uncertain={spend.dailyUncertain}
              reserved={spend.dailyReserved}
              remaining={spend.dailyRemaining}
            />
            <SpendBlock
              label="Monthly (shared account)"
              used={spend.monthlyUsed}
              uncertain={spend.monthlyUncertain}
              reserved={spend.monthlyReserved}
              remaining={spend.monthlyRemaining}
            />
          </div>
          {cloudProjectSpend && (
            <div className="grid grid-cols-2 gap-2 text-center">
              <SpendBlock
                label="Daily (this Cloud project)"
                used={cloudProjectSpend.dailyUsed}
                uncertain={cloudProjectSpend.dailyUncertain}
                reserved={cloudProjectSpend.dailyReserved}
                remaining={cloudProjectSpend.dailyRemaining}
              />
              <SpendBlock
                label="Monthly (this Cloud project)"
                used={cloudProjectSpend.monthlyUsed}
                uncertain={cloudProjectSpend.monthlyUncertain}
                reserved={cloudProjectSpend.monthlyReserved}
                remaining={cloudProjectSpend.monthlyRemaining}
              />
            </div>
          )}
        </div>
      ) : (
        <p className="text-[11px] text-base-content/60">
          No shared research account configured yet. Save a research customer ID
          and OAuth grant to initialize the durable operation ledger.
        </p>
      )}
      {cloudProjectSpend && cloudProjectQuotaNote && (
        <p className="text-[10px] text-base-content/50 leading-snug">
          {cloudProjectQuotaNote}
        </p>
      )}
    </div>
  );
}

export function PlannerValidationStatus({
  status,
  at,
  summary,
}: {
  status: KeywordPlannerSettingsView["config"]["lastValidationStatus"];
  at: string | null;
  summary: string | null;
}) {
  const badge =
    status === "verified"
      ? "badge-success"
      : status === "failed"
        ? "badge-error"
        : "badge-ghost";
  return (
    <div
      className="text-[11px] space-y-0.5"
      data-testid="gakp-validation-status"
    >
      <span className="block text-base-content/60">Last validation</span>
      <span>
        <span className={`badge badge-xs ${badge}`}>{status}</span>
        {at ? (
          <span className="ml-1.5 text-base-content/60">
            {new Date(at).toLocaleString()}
          </span>
        ) : (
          <span className="ml-1.5 text-base-content/50">never</span>
        )}
      </span>
      {summary && (
        <p className="text-base-content/70 leading-snug">{summary}</p>
      )}
    </div>
  );
}

/** Durable, bounded and compact: newest shared-account operations first. */
export function PlannerUsageHistory({
  events,
}: {
  events: KeywordPlannerUsageEvent[];
}) {
  if (events.length === 0) {
    return (
      <p className="text-[11px] text-base-content/50">
        No shared Google Ads Keyword Planner operations recorded yet.
      </p>
    );
  }
  return (
    <details
      className="rounded bg-base-200/30 p-2"
      data-testid="gakp-usage-history"
    >
      <summary className="cursor-pointer text-[11px] font-semibold text-base-content/70">
        Recent operations ({events.length})
      </summary>
      <div className="overflow-x-auto pt-1">
        <table className="table table-xs w-full">
          <thead>
            <tr className="text-[10px] text-base-content/60">
              <th>Time</th>
              <th>Status</th>
              <th className="text-right">Ops</th>
              <th className="text-right">Keywords</th>
              <th>Summary</th>
            </tr>
          </thead>
          <tbody>
            {events.slice(0, 10).map((event) => (
              <tr key={`${event.timestamp}-${event.status}-${event.summary}`}>
                <td className="whitespace-nowrap font-mono text-[10px]">
                  {new Date(event.timestamp).toLocaleString()}
                </td>
                <td>
                  <span
                    className={`badge badge-xs ${
                      event.status === "committed"
                        ? "badge-success"
                        : event.status === "uncertain"
                          ? "badge-warning"
                          : "badge-ghost"
                    }`}
                  >
                    {event.status}
                  </span>
                </td>
                <td className="text-right font-mono text-[10px]">
                  {event.operationsReserved}
                </td>
                <td className="text-right font-mono text-[10px]">
                  {event.keywordCount}
                </td>
                <td className="text-[10px] max-w-[220px] truncate">
                  {event.summary}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function PlannerVerificationResultPanel({
  result,
}: {
  result: KeywordPlannerVerificationResult | null;
}) {
  if (!result) return null;
  const ok = result.ok;
  return (
    <div
      className={`rounded-lg border p-3 text-[11px] space-y-1 ${
        ok ? "border-success/40 bg-success/5" : "border-error/40 bg-error/5"
      }`}
      data-testid="gakp-verification-result"
    >
      <div className="font-semibold">
        {ok
          ? "Connection verified (1 API operation)"
          : `Verification failed (${result.reason})`}
      </div>
      {result.customer && (
        <div>
          Account:{" "}
          <strong>{result.customer.descriptiveName ?? "unknown"}</strong> ·
          Currency: <strong>{result.customer.currencyCode ?? "unknown"}</strong>{" "}
          · Time zone: <strong>{result.customer.timeZone ?? "unknown"}</strong>
        </div>
      )}
      {result.currencyMismatch && (
        <p className="text-warning">
          Observed currency ({result.observedCurrencyCode}) differs from the
          configured research billing currency — the billing currency is
          preserved as the SOURCE currency and display conversion runs through
          the independent SEO currency engine with full provenance.
        </p>
      )}
      {!ok && result.message && <p>{result.message}</p>}
    </div>
  );
}

/** Save + Verify action bar. Verification is strictly manual: exactly one
 *  read-only Google Ads `customer` row query (1 operation). */
export function PlannerActionBar(props: {
  canVerify: boolean;
  verifyPending: boolean;
  savePending: boolean;
  onVerify: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pt-3 border-t border-base-200">
      <div className="min-w-0 flex-1 text-[11px] text-base-content/60">
        Loading this view performs ZERO Google/OAuth calls. &ldquo;Verify
        Connection&rdquo; spends exactly 1 operation on the saved shared
        research account — save settings first.
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          className="btn btn-sm btn-outline gap-1.5"
          onClick={props.onVerify}
          disabled={!props.canVerify || props.verifyPending}
          data-testid="gakp-verify-btn"
        >
          {props.verifyPending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <ShieldCheck className="size-3.5" />
          )}
          Verify Connection (1 API op)
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary gap-1.5"
          onClick={props.onSave}
          disabled={props.savePending}
          data-testid="gakp-save-btn"
        >
          {props.savePending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <ShieldCheck className="size-3.5" />
          )}
          Save Settings
        </button>
      </div>
    </div>
  );
}

export { PlannerCurrencyStatusPanel } from "./GoogleAdsKeywordPlannerCurrencyStatusPanel";
