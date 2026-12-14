import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { toast } from "sonner";
import {
  getOpenPageRankSettingsFn,
  removeOpenPageRankSettingsFn,
  saveOpenPageRankSettingsFn,
  testOpenPageRankConnectionFn,
  type OpenPageRankConnectionTestResult,
} from "@/serverFunctions/openPageRankSettings";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import type { OpenPageRankCachePolicy } from "@/server/lib/openpagerank/types";

export function OpenPageRankSettingsCard({
  projectId,
}: {
  projectId?: string;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["openPageRankSettings", projectId ?? null];
  const query = useQuery({
    queryKey,
    queryFn: () => getOpenPageRankSettingsFn({ data: { projectId } }),
  });

  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [allowPaidPlans, setAllowPaidPlans] = useState(false);
  const [monthlyBudget, setMonthlyBudget] = useState(5000);
  const [maxDomainsPerOp, setMaxDomainsPerOp] = useState(100);
  const [cachePolicy, setCachePolicy] =
    useState<OpenPageRankCachePolicy>("request_scoped");
  const [allowExternalAi, setAllowExternalAi] = useState(false);
  const [testResult, setTestResult] =
    useState<OpenPageRankConnectionTestResult | null>(null);

  useEffect(() => {
    if (!query.data) return;
    const s = query.data.settings;
    setEnabled(s.enabled);
    setAllowPaidPlans(s.allowPaidPlans);
    setMonthlyBudget(s.monthlyDomainBudget);
    setMaxDomainsPerOp(s.maxDomainsPerOperation);
    setCachePolicy(s.cachePolicy);
    setAllowExternalAi(s.allowExternalAiTransmission);
    setApiKey("");
  }, [query.data]);

  const save = useMutation({
    mutationFn: () =>
      saveOpenPageRankSettingsFn({
        data: {
          projectId,
          patch: {
            apiKey: apiKey.trim() || undefined,
            enabled,
            allowPaidPlans,
            monthlyDomainBudget: Math.max(0, monthlyBudget),
            maxDomainsPerOperation: Math.min(100, Math.max(1, maxDomainsPerOp)),
            cachePolicy,
            allowExternalAiTransmission: allowExternalAi,
          },
        },
      }),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKey, next);
      setApiKey("");
      toast.success("Open Page Rank settings saved.");
    },
    onError: (err) => {
      toast.error(getStandardErrorMessage(err));
    },
  });

  const remove = useMutation({
    mutationFn: () => removeOpenPageRankSettingsFn({ data: { projectId } }),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKey, next);
      setApiKey("");
      setTestResult(null);
      toast.success("Open Page Rank saved settings cleared.");
    },
    onError: (err) => {
      toast.error(getStandardErrorMessage(err));
    },
  });

  const testConn = useMutation({
    mutationFn: () =>
      testOpenPageRankConnectionFn({
        data: { projectId, apiKey: apiKey.trim() || undefined },
      }),
    onSuccess: (res) => {
      setTestResult(res);
      void queryClient.invalidateQueries({ queryKey });
      if (res.ok)
        toast.success("Open Page Rank connection verified (0 domains spent).");
      else toast.error(res.message);
    },
    onError: (err) => {
      toast.error(getStandardErrorMessage(err));
    },
  });

  const view = query.data;
  const usage = testResult?.usage ?? view?.settings.lastUsageSnapshot ?? null;
  const asOf = testResult?.asOf ?? view?.settings.lastHealthAsOf ?? null;

  return (
    <div
      className="card bg-base-100 border border-base-300"
      data-testid="openpagerank-settings-card"
    >
      <div className="card-body p-4 space-y-3 text-sm">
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
              {view?.configured
                ? `Configured (${view.source})`
                : "Not configured"}
            </span>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <span className="text-xs text-base-content/70">Enable</span>
              <input
                type="checkbox"
                className="toggle toggle-sm toggle-primary"
                checked={enabled}
                onChange={(e) => setEnabled(e.currentTarget.checked)}
                data-testid="opr-enabled-toggle"
              />
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="form-control w-full">
            <span className="label-text text-xs mb-1 flex items-center gap-1">
              <Key className="size-3" />
              API Key (
              {view?.maskedApiKey
                ? `saved: ${view.maskedApiKey}`
                : "opr_live_... or .env.openpagerank"}
              )
            </span>
            <input
              type="password"
              className="input input-sm input-bordered w-full font-mono text-xs"
              placeholder={
                view?.configured
                  ? "Leave blank to keep existing key"
                  : "opr_live_..."
              }
              value={apiKey}
              onChange={(e) => setApiKey(e.currentTarget.value)}
              autoComplete="off"
              data-testid="opr-api-key-input"
            />
          </label>

          <label className="form-control w-full">
            <span className="label-text text-xs mb-1">Cache Policy</span>
            <select
              className="select select-sm select-bordered w-full text-xs"
              value={cachePolicy}
              onChange={(e) => {
                const v = e.currentTarget.value;
                if (
                  v === "request_scoped" ||
                  v === "ephemeral_24h" ||
                  v === "disabled"
                ) {
                  setCachePolicy(v);
                }
              }}
              data-testid="opr-cache-policy-select"
            >
              <option value="request_scoped">
                Request-scoped only (default)
              </option>
              <option value="ephemeral_24h">24h ephemeral cache</option>
              <option value="disabled">Disabled (strictly transient)</option>
            </select>
          </label>

          <label className="form-control w-full">
            <span className="label-text text-xs mb-1">
              Monthly Domain Budget
            </span>
            <input
              type="number"
              min={0}
              max={4000000}
              className="input input-sm input-bordered w-full font-mono text-xs"
              value={monthlyBudget}
              onChange={(e) =>
                setMonthlyBudget(Number(e.currentTarget.value) || 0)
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
              value={maxDomainsPerOp}
              onChange={(e) =>
                setMaxDomainsPerOp(Number(e.currentTarget.value) || 1)
              }
              data-testid="opr-max-domains-input"
            />
          </label>
        </div>

        <div className="rounded-lg bg-base-200/50 p-2.5 text-xs grid grid-cols-2 sm:grid-cols-3 gap-2">
          <div>
            <span className="text-base-content/55 block text-[11px]">
              Account Tier
            </span>
            <span
              className="font-mono font-medium"
              data-testid="opr-account-tier"
            >
              {usage?.tier ?? "free (default policy)"}
            </span>
          </div>
          <div>
            <span className="text-base-content/55 block text-[11px]">
              Quota (Used / Remaining)
            </span>
            <span
              className="font-mono font-medium"
              data-testid="opr-quota-summary"
            >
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
              {usage
                ? `${usage.requestsPerMinute} req/min`
                : "60 req/min (Free)"}
            </span>
          </div>
          <div>
            <span className="text-base-content/55 block text-[11px]">
              Reset Date
            </span>
            <span className="font-mono text-[11px]">
              {usage?.resetsAt
                ? usage.resetsAt.slice(0, 10)
                : "Monthly (1st UTC)"}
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

        <div className="flex flex-wrap gap-4 text-xs">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              className="checkbox checkbox-xs"
              checked={allowPaidPlans}
              onChange={(e) => setAllowPaidPlans(e.currentTarget.checked)}
            />
            <span>
              Allow paid-tier keys (default: free-only, never auto-upgrades)
            </span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              className="checkbox checkbox-xs"
              checked={allowExternalAi}
              onChange={(e) => setAllowExternalAi(e.currentTarget.checked)}
            />
            <span>Allow SAM to transmit OPR data externally</span>
          </label>
        </div>

        <div className="flex items-start gap-1.5 text-[11px] text-base-content/65">
          <Shield className="size-3.5 shrink-0 mt-0.5 text-primary" />
          <span>
            Free keys bind to one IPv4 address (403 address_error otherwise).
            Zero automatic page-load lookups, 0 automatic retries,
            request-scoped processing without mirror dataset storage.
          </span>
        </div>

        {testResult ? (
          <div
            className={`alert text-xs p-2 ${testResult.ok ? "alert-success" : "alert-error"}`}
            data-testid="opr-test-result"
          >
            {testResult.ok ? (
              <CheckCircle2 className="size-4" />
            ) : (
              <AlertTriangle className="size-4" />
            )}
            <span>{testResult.message}</span>
          </div>
        ) : view?.settings.lastTestError ? (
          <div className="alert alert-warning text-xs p-2">
            <AlertTriangle className="size-4" />
            <span>Last check: {view.settings.lastTestError}</span>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-sm btn-primary gap-1.5"
              disabled={save.isPending}
              onClick={() => save.mutate()}
              data-testid="opr-save-btn"
            >
              {save.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Save className="size-3.5" />
              )}
              Save
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline gap-1.5"
              disabled={testConn.isPending}
              onClick={() => testConn.mutate()}
              data-testid="opr-test-btn"
            >
              {testConn.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              Test Connection (0 credits)
            </button>
          </div>
          {view?.source === "project" || view?.source === "organization" ? (
            <button
              type="button"
              className="btn btn-sm btn-ghost text-error gap-1"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
              data-testid="opr-remove-btn"
            >
              <Trash2 className="size-3.5" />
              Clear Saved
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
