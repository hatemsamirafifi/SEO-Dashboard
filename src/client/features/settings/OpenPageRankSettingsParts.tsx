import {
  AlertTriangle,
  CheckCircle2,
  Globe,
  Key,
  Loader2,
  RefreshCw,
  Save,
  Shield,
  Trash2,
} from "lucide-react";
import type {
  OpenPageRankConnectionTestResult,
  OpenPageRankSettingsView,
} from "@/serverFunctions/openPageRankSettings";
import type {
  OpenPageRankCachePolicy,
  OpenPageRankUsageSnapshot,
} from "@/server/lib/openpagerank/types";

export function OpenPageRankCardHeader(props: {
  view: OpenPageRankSettingsView | undefined;
  enabled: boolean;
  onEnabledChange: (value: boolean) => void;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="font-semibold flex items-center gap-2">
          <Globe className="size-4 text-primary" />
          Open Page Rank (Keywords Everywhere)
        </h3>
        <p className="text-xs text-base-content/65 mt-0.5">
          Optional Common Crawl domain &amp; host authority (0–10). Distinct
          from Moz DA/PA, Mangools LPS, and SE Ranking InLink Rank.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="badge badge-ghost badge-xs">
          {props.view?.configured
            ? `Configured (${props.view.source})`
            : "Not configured"}
        </span>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <span className="text-xs text-base-content/70">Enable</span>
          <input
            type="checkbox"
            className="toggle toggle-sm toggle-primary"
            checked={props.enabled}
            onChange={(e) => props.onEnabledChange(e.currentTarget.checked)}
            data-testid="opr-enabled-toggle"
          />
        </label>
      </div>
    </div>
  );
}

export function OpenPageRankCredentialsFields(props: {
  view: OpenPageRankSettingsView | undefined;
  apiKey: string;
  onApiKeyChange: (value: string) => void;
  cachePolicy: OpenPageRankCachePolicy;
  onCachePolicyChange: (value: OpenPageRankCachePolicy) => void;
  monthlyBudget: number;
  onMonthlyBudgetChange: (value: number) => void;
  maxDomainsPerOp: number;
  onMaxDomainsPerOpChange: (value: number) => void;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <label className="form-control w-full">
        <span className="label-text text-xs mb-1 flex items-center gap-1">
          <Key className="size-3" />
          API Key (
          {props.view?.maskedApiKey
            ? `saved: ${props.view.maskedApiKey}`
            : "opr_live_... or .env.openpagerank"}
          )
        </span>
        <input
          type="password"
          className="input input-sm input-bordered w-full font-mono text-xs"
          placeholder={
            props.view?.configured
              ? "Leave blank to keep existing key"
              : "opr_live_..."
          }
          value={props.apiKey}
          onChange={(e) => props.onApiKeyChange(e.currentTarget.value)}
          autoComplete="off"
          data-testid="opr-api-key-input"
        />
      </label>

      <label className="form-control w-full">
        <span className="label-text text-xs mb-1">Cache Policy</span>
        <select
          className="select select-sm select-bordered w-full text-xs"
          value={props.cachePolicy}
          onChange={(e) => {
            const v = e.currentTarget.value;
            if (
              v === "request_scoped" ||
              v === "ephemeral_24h" ||
              v === "disabled"
            ) {
              props.onCachePolicyChange(v);
            }
          }}
          data-testid="opr-cache-policy-select"
        >
          <option value="request_scoped">Request-scoped only (default)</option>
          <option value="ephemeral_24h">24h ephemeral cache</option>
          <option value="disabled">Disabled (strictly transient)</option>
        </select>
      </label>

      <label className="form-control w-full">
        <span className="label-text text-xs mb-1">Monthly Domain Budget</span>
        <input
          type="number"
          min={0}
          max={4000000}
          className="input input-sm input-bordered w-full font-mono text-xs"
          value={props.monthlyBudget}
          onChange={(e) =>
            props.onMonthlyBudgetChange(Number(e.currentTarget.value) || 0)
          }
          data-testid="opr-monthly-budget-input"
        />
      </label>

      <label className="form-control w-full">
        <span className="label-text text-xs mb-1">
          Max Domains / Operation (cap 100)
        </span>
        <input
          type="number"
          min={1}
          max={100}
          className="input input-sm input-bordered w-full font-mono text-xs"
          value={props.maxDomainsPerOp}
          onChange={(e) =>
            props.onMaxDomainsPerOpChange(Number(e.currentTarget.value) || 1)
          }
          data-testid="opr-max-domains-input"
        />
      </label>
    </div>
  );
}

export function OpenPageRankUsageSummary(props: {
  view: OpenPageRankSettingsView | undefined;
  usage: OpenPageRankUsageSnapshot | null;
  asOf: string | null;
}) {
  const { view, usage, asOf } = props;
  return (
    <div className="rounded-lg bg-base-200/50 p-2.5 text-xs grid grid-cols-2 sm:grid-cols-3 gap-2">
      <div>
        <span className="text-base-content/55 block text-[11px]">
          Account Tier
        </span>
        <span className="font-mono font-medium" data-testid="opr-account-tier">
          {usage?.tier ?? "free (default policy)"}
        </span>
      </div>
      <div>
        <span className="text-base-content/55 block text-[11px]">
          Quota (Used / Remaining)
        </span>
        <span className="font-mono font-medium" data-testid="opr-quota-summary">
          {(() => {
            if (!usage) {
              return `Local: ${view?.localMonthlyQuota.effectiveMonthlyExposure ?? 0} domains`;
            }
            const ledgerRem = view?.localMonthlyQuota.lastProviderRemaining;
            const rem =
              ledgerRem !== null && ledgerRem !== undefined
                ? Math.min(usage.domainsRemaining, ledgerRem)
                : usage.domainsRemaining;
            const used = Math.max(
              usage.domainsUsed,
              view?.localMonthlyQuota.effectiveMonthlyExposure ?? 0,
              usage.monthlyDomainLimit - rem,
            );
            return `${used.toLocaleString()} / ${rem.toLocaleString()} of ${usage.monthlyDomainLimit.toLocaleString()}`;
          })()}
        </span>
      </div>
      <div>
        <span className="text-base-content/55 block text-[11px]">
          Rate Limit
        </span>
        <span className="font-mono font-medium">
          {usage ? `${usage.requestsPerMinute} req/min` : "60 req/min (Free)"}
        </span>
      </div>
      <div>
        <span className="text-base-content/55 block text-[11px]">
          Reset Date
        </span>
        <span className="font-mono text-[11px]">
          {usage?.resetsAt ? usage.resetsAt.slice(0, 10) : "Monthly (1st UTC)"}
        </span>
      </div>
      <div>
        <span className="text-base-content/55 block text-[11px]">
          Data Release (as_of)
        </span>
        <span className="font-mono text-[11px]" data-testid="opr-as-of">
          {asOf ?? "Unknown (test connection)"}
        </span>
      </div>
      <div>
        <span className="text-base-content/55 block text-[11px]">
          Auto-Enrichment
        </span>
        <span className="badge badge-outline badge-xs font-mono">
          Disabled (manual only)
        </span>
      </div>
    </div>
  );
}

export function OpenPageRankPolicyToggles(props: {
  allowPaidPlans: boolean;
  onAllowPaidPlansChange: (value: boolean) => void;
  allowExternalAi: boolean;
  onAllowExternalAiChange: (value: boolean) => void;
}) {
  return (
    <>
      <div className="flex flex-wrap gap-4 text-xs">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={props.allowPaidPlans}
            onChange={(e) =>
              props.onAllowPaidPlansChange(e.currentTarget.checked)
            }
          />
          <span>
            Allow paid-tier keys (default: free-only, never auto-upgrades)
          </span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={props.allowExternalAi}
            onChange={(e) =>
              props.onAllowExternalAiChange(e.currentTarget.checked)
            }
          />
          <span>Allow SAM to transmit OPR data externally</span>
        </label>
      </div>

      <div className="flex items-start gap-1.5 text-[11px] text-base-content/65">
        <Shield className="size-3.5 shrink-0 mt-0.5 text-primary" />
        <span>
          Free keys bind to one IPv4 address (403 address_error otherwise). Zero
          automatic page-load lookups, 0 automatic retries, request-scoped
          processing without mirror dataset storage.
        </span>
      </div>
    </>
  );
}

export function OpenPageRankTestResultAlert(props: {
  testResult: OpenPageRankConnectionTestResult | null;
  lastTestError: string | null | undefined;
}) {
  if (props.testResult) {
    return (
      <div
        className={`alert text-xs p-2 ${props.testResult.ok ? "alert-success" : "alert-error"}`}
        data-testid="opr-test-result"
      >
        {props.testResult.ok ? (
          <CheckCircle2 className="size-4" />
        ) : (
          <AlertTriangle className="size-4" />
        )}
        <span>{props.testResult.message}</span>
      </div>
    );
  }
  if (props.lastTestError) {
    return (
      <div className="alert alert-warning text-xs p-2">
        <AlertTriangle className="size-4" />
        <span>Last check: {props.lastTestError}</span>
      </div>
    );
  }
  return null;
}

export function OpenPageRankActionButtons(props: {
  savePending: boolean;
  testPending: boolean;
  removePending: boolean;
  canRemove: boolean;
  onSave: () => void;
  onTestConnection: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-sm btn-primary gap-1.5"
          disabled={props.savePending}
          onClick={props.onSave}
          data-testid="opr-save-btn"
        >
          {props.savePending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Save className="size-3.5" />
          )}
          Save
        </button>
        <button
          type="button"
          className="btn btn-sm btn-outline gap-1.5"
          disabled={props.testPending}
          onClick={props.onTestConnection}
          data-testid="opr-test-btn"
        >
          {props.testPending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <RefreshCw className="size-3.5" />
          )}
          Test Connection (0 credits)
        </button>
      </div>
      {props.canRemove ? (
        <button
          type="button"
          className="btn btn-sm btn-ghost text-error gap-1"
          disabled={props.removePending}
          onClick={props.onRemove}
          data-testid="opr-remove-btn"
        >
          <Trash2 className="size-3.5" />
          Clear Saved
        </button>
      ) : null}
    </div>
  );
}
