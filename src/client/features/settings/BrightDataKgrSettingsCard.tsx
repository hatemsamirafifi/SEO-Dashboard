/* eslint-disable eslint/max-lines, eslint/max-lines-per-function */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Key,
  Loader2,
  RefreshCw,
  Save,
  Shield,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  getBrightDataSettingsFn,
  removeBrightDataSettingsFn,
  saveBrightDataSettingsFn,
  testBrightDataConnectionFn,
  type BrightDataConnectionTestResult,
  type BrightDataSettingsView,
} from "@/serverFunctions/brightDataSettings";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import type {
  BrightDataBillingReconciliationStatus,
  BrightDataMode,
  BrightDataPaidOverageEvidenceStatus,
  BrightDataQuotaResetPeriod,
} from "@/server/lib/brightdata/types";

function toNumberOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function toDatetimeLocal(iso: string | null | undefined): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  return new Date(parsed).toISOString().slice(0, 16);
}

function fromDatetimeLocal(value: string): string | null {
  if (!value) return null;
  const normalized = /(?:[zZ]|[+-]\d{2}:\d{2})$/.test(value)
    ? value
    : `${value}Z`;
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function formatCheckDate(iso: string | null | undefined): string {
  if (!iso) return "never";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "unknown";
  return new Date(parsed).toLocaleString();
}

function getStatusBadgeInfo(data: BrightDataSettingsView | undefined) {
  if (data?.activationReady) {
    return { badgeClass: "badge-success", label: "Active & Verified" };
  }
  if (data?.settings.enabled) {
    return { badgeClass: "badge-warning", label: "Blocked by Gate" };
  }
  return { badgeClass: "badge-ghost", label: "Disabled" };
}

function LiveCheckStatusPanel({
  settings,
}: {
  settings: BrightDataSettingsView["settings"] | undefined;
}) {
  const liveCheckFresh =
    settings?.lastLiveCheckAt != null &&
    Date.now() - Date.parse(settings.lastLiveCheckAt) <= 7 * 86_400_000;
  const ageText = !settings?.lastLiveCheckAt
    ? " (missing — blocks live calls)"
    : liveCheckFresh
      ? " (fresh, within 7 days)"
      : " (stale, older than 7 days)";

  return (
    <div className="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-1.5">
      <div className="text-sm font-medium">
        Fresh Non-Billable Connection Check
      </div>
      <div className="text-xs text-base-content/80">
        Last check:{" "}
        <span
          className={liveCheckFresh ? "text-success" : "text-warning"}
          data-testid="brightdata-live-check-age"
        >
          {formatCheckDate(settings?.lastLiveCheckAt)}
          {ageText}
        </span>
      </div>
      <div className="text-xs text-base-content/80">
        Zone active:{" "}
        <span className="font-semibold">
          {settings?.lastLiveCheckZoneActive ? "yes" : "no / unverified"}
        </span>
        {" · Bust action: "}
        <span
          className={
            settings?.lastLiveCheckBustAction === "notify"
              ? "text-error font-semibold"
              : settings?.lastLiveCheckBustAction === "disable" ||
                  settings?.lastLiveCheckBustAction === "disable_notify"
                ? "text-success font-semibold"
                : "font-semibold"
          }
        >
          {settings?.lastLiveCheckBustAction ?? "unknown"}
          {settings?.lastLiveCheckBustAction === "notify"
            ? " (notification-only — NOT a hard cap)"
            : settings?.lastLiveCheckBustAction === "disable_notify"
              ? " (suspend & alert — hard cap)"
              : settings?.lastLiveCheckBustAction === "disable"
                ? " (suspend — hard cap)"
                : ""}
        </span>
        {" · Balance: "}
        <span className="font-semibold">
          {settings?.lastLiveCheckBalance ?? "unknown"}
        </span>
      </div>
      <p className="text-[11px] text-base-content/60">
        “Test Connection (Non-Billable)” runs Control Panel API reads only —
        zero SERP requests, zero credits. It refreshes this snapshot without
        enabling the provider.
      </p>
    </div>
  );
}

function SpendTelemetryGrid({
  spend,
  settings,
  dailyLimit,
  monthlyLimit,
}: {
  spend: BrightDataSettingsView["spend"];
  settings: BrightDataSettingsView["settings"] | undefined;
  dailyLimit: number;
  monthlyLimit: number;
}) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 rounded-lg bg-base-200/60 p-3 text-xs">
      <div>
        <div className="text-base-content/60">Daily Used / Cap</div>
        <div className="font-semibold">
          {spend.account.dailySpent + spend.account.dailyReserved} /{" "}
          {dailyLimit}
        </div>
      </div>
      <div>
        <div className="text-base-content/60">Monthly Used / Local Cap</div>
        <div className="font-semibold">
          {spend.account.monthlySpent + spend.account.monthlyReserved} /{" "}
          {monthlyLimit}
        </div>
      </div>
      <div>
        <div className="text-base-content/60">Reservations (monthly)</div>
        <div className="font-semibold">{spend.account.monthlyReserved}</div>
      </div>
      <div>
        <div className="text-base-content/60">Uncertain Units (monthly)</div>
        <div className="font-semibold">{spend.account.monthlyUncertain}</div>
      </div>
      <div>
        <div className="text-base-content/60">Cache Hits / Avoided</div>
        <div className="font-semibold">
          {spend.telemetry.cacheHits} / {spend.telemetry.avoidedRequests}
        </div>
      </div>
      <div>
        <div className="text-base-content/60">Shared External Usage</div>
        <div className="font-semibold">
          {settings?.sharedExternalUsage ?? 0}
        </div>
      </div>
    </div>
  );
}

function ConnectionTestBanner({
  testResult,
}: {
  testResult: BrightDataConnectionTestResult;
}) {
  return (
    <div
      className={`rounded-lg border p-3 text-xs space-y-1 ${
        testResult.ok
          ? "border-success/40 bg-success/10"
          : "border-error/40 bg-error/10"
      }`}
    >
      <div className="font-medium flex items-center gap-1.5">
        {testResult.ok ? (
          <CheckCircle2 className="h-3.5 w-3.5 text-success" />
        ) : (
          <Shield className="h-3.5 w-3.5 text-error" />
        )}
        <span>{testResult.message}</span>
      </div>
      <div className="text-base-content/75">
        Zone type: {testResult.zoneType ?? "unknown"} • Format:{" "}
        {testResult.dataFormat ?? "unknown"} • Bust action:{" "}
        {testResult.usageLimitBustAction ?? "unknown"} • Limit:{" "}
        {testResult.usageLimitValue ?? "none"}
        {testResult.usageLimitUnit ? ` ${testResult.usageLimitUnit}` : ""}
        {testResult.usageLimitCycle ? ` (${testResult.usageLimitCycle})` : ""} •
        Balance: {testResult.balanceSnapshot?.balance ?? "unknown"} • Pending
        costs: ${testResult.balanceSnapshot?.pendingCosts ?? 0}
      </div>
      {testResult.paidOverageRiskNote ? (
        <div
          className="text-warning-content"
          data-testid="brightdata-notify-risk-note"
        >
          {testResult.paidOverageRiskNote}
        </div>
      ) : null}
      {testResult.securityWarning ? (
        <div className="text-warning-content">{testResult.securityWarning}</div>
      ) : null}
    </div>
  );
}

export function BrightDataKgrSettingsCard({
  projectId,
}: {
  projectId?: string;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["brightDataSettings", projectId ?? null];

  const query = useQuery({
    queryKey,
    queryFn: () => getBrightDataSettingsFn({ data: { projectId } }),
  });

  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [zone, setZone] = useState("");
  const [mode, setMode] = useState<BrightDataMode>("on_demand");
  const [cacheTtlDays, setCacheTtlDays] = useState(30);
  const [dailyLimit, setDailyLimit] = useState(100);
  const [monthlyLimit, setMonthlyLimit] = useState(3000);
  const [maxBatchSize, setMaxBatchSize] = useState(25);
  const [verifiedFreeAllowance, setVerifiedFreeAllowance] =
    useState<string>("");
  const [totalMonthlyFreeAllowance, setTotalMonthlyFreeAllowance] =
    useState<string>("");
  const [previouslyConfirmedConsumption, setPreviouslyConfirmedConsumption] =
    useState<string>("");
  const [sharedExternalUsage, setSharedExternalUsage] = useState<string>("0");
  const [quotaResetPeriod, setQuotaResetPeriod] =
    useState<BrightDataQuotaResetPeriod>("unknown");
  const [quotaResetAt, setQuotaResetAt] = useState("");
  const [reconciliationStatus, setReconciliationStatus] =
    useState<BrightDataBillingReconciliationStatus>("pending");
  const [paidOveragePreventionVerified, setPaidOveragePreventionVerified] =
    useState(false);
  const [paidOverageEvidenceStatus, setPaidOverageEvidenceStatus] =
    useState<BrightDataPaidOverageEvidenceStatus>("unverified");
  const [paidOverageEvidenceNote, setPaidOverageEvidenceNote] = useState("");
  const [evidenceNote, setEvidenceNote] = useState("");
  const [testResult, setTestResult] =
    useState<BrightDataConnectionTestResult | null>(null);

  useEffect(() => {
    if (!query.data) return;
    const s = query.data.settings;
    setEnabled(s.enabled);
    setZone(s.zone);
    setMode(s.mode);
    setCacheTtlDays(Math.max(1, Math.round(s.cacheTtlSeconds / 86_400)));
    setDailyLimit(s.dailyRequestLimit);
    setMonthlyLimit(s.monthlyRequestLimit);
    setMaxBatchSize(s.maxBatchSize);
    setVerifiedFreeAllowance(
      s.verifiedFreeAllowance !== null ? String(s.verifiedFreeAllowance) : "",
    );
    setTotalMonthlyFreeAllowance(
      s.totalMonthlyFreeAllowance !== null
        ? String(s.totalMonthlyFreeAllowance)
        : "",
    );
    setPreviouslyConfirmedConsumption(
      s.previouslyConfirmedConsumption !== null
        ? String(s.previouslyConfirmedConsumption)
        : "",
    );
    setSharedExternalUsage(String(s.sharedExternalUsage ?? 0));
    setQuotaResetPeriod(s.quotaResetPeriod);
    setQuotaResetAt(toDatetimeLocal(s.quotaResetAt));
    setReconciliationStatus(s.billingReconciliationStatus);
    setPaidOveragePreventionVerified(s.paidOveragePreventionVerified);
    setPaidOverageEvidenceStatus(s.paidOverageEvidenceStatus);
    setPaidOverageEvidenceNote(s.paidOverageEvidenceNote ?? "");
    setEvidenceNote(s.freeCreditEvidenceNote ?? "");
    setApiKey("");
  }, [query.data]);

  const save = useMutation({
    mutationFn: async () =>
      saveBrightDataSettingsFn({
        data: {
          projectId,
          patch: {
            apiKey: apiKey.trim() || undefined,
            enabled,
            zone: zone.trim(),
            mode,
            cacheTtlSeconds: Math.max(1, cacheTtlDays) * 86_400,
            dailyRequestLimit: dailyLimit,
            monthlyRequestLimit: monthlyLimit,
            maxBatchSize,
            verifiedFreeAllowance: toNumberOrNull(verifiedFreeAllowance),
            billingReconciliationStatus: reconciliationStatus,
            paidOveragePreventionVerified,
            lastValidatedAt: testResult?.ok
              ? testResult.checkedAt
              : (query.data?.settings.lastValidatedAt ?? null),
            freeCreditEvidenceNote: evidenceNote.trim() || null,
            totalMonthlyFreeAllowance: toNumberOrNull(
              totalMonthlyFreeAllowance,
            ),
            previouslyConfirmedConsumption: toNumberOrNull(
              previouslyConfirmedConsumption,
            ),
            sharedExternalUsage: Math.max(0, Number(sharedExternalUsage) || 0),
            quotaResetPeriod,
            quotaResetAt: fromDatetimeLocal(quotaResetAt),
            paidOverageEvidenceStatus,
            paidOverageEvidenceNote: paidOverageEvidenceNote.trim() || null,
          },
        },
      }),
    onSuccess: async () => {
      toast.success("Bright Data KGR settings saved");
      setApiKey("");
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(getStandardErrorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: async () => removeBrightDataSettingsFn({ data: { projectId } }),
    onSuccess: async () => {
      toast.success("Bright Data KGR settings removed");
      setTestResult(null);
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(getStandardErrorMessage(err)),
  });

  const testConn = useMutation({
    mutationFn: async () =>
      testBrightDataConnectionFn({
        data: {
          projectId,
          apiKey: apiKey.trim() || undefined,
          zone: zone.trim() || undefined,
        },
      }),
    onSuccess: async (res) => {
      setTestResult(res);
      if (res.ok) {
        toast.success(res.message);
      } else {
        toast.error(res.message);
      }
      // The non-billable live-check snapshot is persisted server-side; the
      // refreshed view exposes it in the activation gates.
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(getStandardErrorMessage(err)),
  });

  const data = query.data;
  const spend = data?.spend;
  const settings = data?.settings;
  const statusBadge = getStatusBadgeInfo(data);

  return (
    <div
      className="rounded-xl border border-base-300 bg-base-100 p-4 space-y-4"
      data-testid="brightdata-kgr-settings-card"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold text-base-content">
              Bright Data — KGR Allintitle Count Provider
            </h3>
            <span className={`badge badge-sm ${statusBadge.badgeClass}`}>
              {statusBadge.label}
            </span>
          </div>
          <p className="text-xs text-base-content/70 mt-1">
            Dedicated strictly to KGR <code>allintitle:</code> counts (Google
            Desktop Full JSON). Never used for rank tracking or generic SERP
            enrichment. Paid overage & automatic retries are prohibited.
          </p>
        </div>
        <label className="flex items-center gap-2 cursor-pointer text-sm font-medium">
          <input
            type="checkbox"
            className="toggle toggle-sm toggle-primary"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            aria-label="Enable Bright Data KGR provider"
          />
          <span>{enabled ? "Enabled" : "Disabled"}</span>
        </label>
      </div>

      {data && data.activationBlockers.length > 0 ? (
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs space-y-1">
          <div className="font-medium flex items-center gap-1.5 text-warning-content">
            <AlertTriangle className="h-3.5 w-3.5 text-warning shrink-0" />
            <span>Fail-closed activation gates blocking live requests:</span>
          </div>
          <ul className="list-disc pl-5 space-y-0.5 text-base-content/80">
            {data.activationBlockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label className="form-control">
          <span className="label-text text-xs font-medium flex items-center gap-1.5 mb-1">
            <Key className="h-3.5 w-3.5" />
            Bright Data API Token{" "}
            {data?.apiKeyMasked ? `(${data.apiKeyMasked})` : ""}
          </span>
          <input
            type="password"
            className="input input-bordered input-sm w-full"
            placeholder={
              data?.configured
                ? "Leave blank to keep stored token"
                : "Enter rotated API token"
            }
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="off"
          />
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            SERP API Zone Name
          </span>
          <input
            type="text"
            className="input input-bordered input-sm w-full"
            placeholder="serp_api1"
            value={zone}
            onChange={(e) => setZone(e.target.value)}
          />
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Lookup Mode
          </span>
          <select
            className="select select-bordered select-sm w-full"
            value={mode}
            onChange={(e) => {
              const next = e.target.value;
              if (next === "on_demand" || next === "cache_only") {
                setMode(next);
              }
            }}
          >
            <option value="on_demand">On Demand (Confirmation Required)</option>
            <option value="cache_only">Cache Only (0 Live Requests)</option>
          </select>
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Cache TTL (days)
          </span>
          <input
            type="number"
            min={1}
            max={90}
            className="input input-bordered input-sm w-full"
            value={cacheTtlDays}
            onChange={(e) => setCacheTtlDays(Number(e.target.value) || 30)}
          />
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Daily Request Limit
          </span>
          <input
            type="number"
            min={1}
            max={1000}
            className="input input-bordered input-sm w-full"
            value={dailyLimit}
            onChange={(e) => setDailyLimit(Number(e.target.value) || 100)}
          />
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Local Monthly Cap (requests)
          </span>
          <input
            type="number"
            min={1}
            max={10000}
            className="input input-bordered input-sm w-full"
            value={monthlyLimit}
            onChange={(e) => setMonthlyLimit(Number(e.target.value) || 3000)}
          />
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Max Batch Size
          </span>
          <input
            type="number"
            min={1}
            max={100}
            className="input input-bordered input-sm w-full"
            value={maxBatchSize}
            onChange={(e) => setMaxBatchSize(Number(e.target.value) || 25)}
          />
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Total Monthly Free Allowance (e.g. 5,000)
          </span>
          <input
            type="number"
            min={0}
            max={1000000}
            placeholder="Unverified (blocks live calls)"
            className="input input-bordered input-sm w-full"
            value={totalMonthlyFreeAllowance}
            onChange={(e) => setTotalMonthlyFreeAllowance(e.target.value)}
          />
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Previously Confirmed Consumption
          </span>
          <input
            type="number"
            min={0}
            max={1000000}
            placeholder="Unverified (blocks live calls)"
            className="input input-bordered input-sm w-full"
            value={previouslyConfirmedConsumption}
            onChange={(e) => setPreviouslyConfirmedConsumption(e.target.value)}
          />
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Verified Remaining Balance (free units left)
          </span>
          <input
            type="number"
            min={0}
            max={100000}
            placeholder="Unverified (blocks live calls)"
            className="input input-bordered input-sm w-full"
            value={verifiedFreeAllowance}
            onChange={(e) => setVerifiedFreeAllowance(e.target.value)}
          />
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Shared External Usage (used outside OpenSEO since verification)
          </span>
          <input
            type="number"
            min={0}
            max={1000000}
            className="input input-bordered input-sm w-full"
            value={sharedExternalUsage}
            onChange={(e) => setSharedExternalUsage(e.target.value)}
          />
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Quota Reset Period
          </span>
          <select
            className="select select-bordered select-sm w-full"
            value={quotaResetPeriod}
            onChange={(e) => {
              const next = e.target.value;
              if (
                next === "monthly_calendar" ||
                next === "billing_cycle" ||
                next === "unknown"
              ) {
                setQuotaResetPeriod(next);
              }
            }}
          >
            <option value="unknown">Unknown (blocks live calls)</option>
            <option value="monthly_calendar">Monthly calendar</option>
            <option value="billing_cycle">Billing cycle</option>
          </select>
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Quota Reset At (UTC, must be in the future)
          </span>
          <input
            type="datetime-local"
            className="input input-bordered input-sm w-full"
            value={quotaResetAt}
            onChange={(e) => setQuotaResetAt(e.target.value)}
          />
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Billing Reconciliation Status
          </span>
          <select
            className="select select-bordered select-sm w-full"
            value={reconciliationStatus}
            onChange={(e) => {
              const next = e.target.value;
              if (
                next === "pending" ||
                next === "verified" ||
                next === "discrepancy" ||
                next === "unknown"
              ) {
                setReconciliationStatus(next);
              }
            }}
          >
            <option value="pending">Pending Verification</option>
            <option value="verified">Verified</option>
            <option value="discrepancy">Discrepancy</option>
            <option value="unknown">Unknown</option>
          </select>
        </label>

        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Free-Credit Evidence Note
          </span>
          <input
            type="text"
            placeholder="e.g., Control panel screenshot: 4991-4992/5000 free"
            className="input input-bordered input-sm w-full"
            value={evidenceNote}
            onChange={(e) => setEvidenceNote(e.target.value)}
          />
        </label>
      </div>

      <div className="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-2">
        <div className="text-sm font-medium">Paid Overage Protection</div>
        <label className="flex items-start gap-2 cursor-pointer text-sm font-medium">
          <input
            type="checkbox"
            className="checkbox checkbox-sm checkbox-primary mt-0.5"
            checked={paidOveragePreventionVerified}
            onChange={(e) => setPaidOveragePreventionVerified(e.target.checked)}
            aria-label="Verify provider-side paid overage prevention"
          />
          <span>
            Operator checkbox: provider-side paid overage &amp; auto-recharge
            prevention verified
            <span className="block text-xs font-normal text-base-content/70">
              Required but NOT sufficient on its own — activation additionally
              requires hard-cap evidence below plus a fresh live account check.
            </span>
          </span>
        </label>
        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Paid Overage Evidence Status
          </span>
          <select
            className="select select-bordered select-sm w-full"
            value={paidOverageEvidenceStatus}
            onChange={(e) => {
              const next = e.target.value;
              if (
                next === "unverified" ||
                next === "notify_only_risk" ||
                next === "hard_cap_verified"
              ) {
                setPaidOverageEvidenceStatus(next);
              }
            }}
          >
            <option value="unverified">Unverified (blocks live calls)</option>
            <option value="notify_only_risk">
              Notify-only risk observed ($10/mo alert is not a hard cap)
            </option>
            <option value="hard_cap_verified">
              Hard cap verified in Control Panel
            </option>
          </select>
        </label>
        <label className="form-control">
          <span className="label-text text-xs font-medium mb-1">
            Paid Overage Evidence Note (required for hard cap)
          </span>
          <input
            type="text"
            placeholder="e.g., Control Panel zone settings: auto-recharge disabled, spend limit stops requests"
            className="input input-bordered input-sm w-full"
            value={paidOverageEvidenceNote}
            onChange={(e) => setPaidOverageEvidenceNote(e.target.value)}
          />
        </label>
        <div className="text-xs text-base-content/70">
          Free-credit evidence last verified:{" "}
          {settings?.lastValidatedAt
            ? new Date(settings.lastValidatedAt).toLocaleString()
            : "never (missing or stale evidence blocks live requests)"}
        </div>
        <p className="text-[11px] text-warning-content/90">
          Note: a notification-only spend limit (e.g., $10/mo alert) does NOT
          enforce a hard cap on paid overage.
        </p>
      </div>

      <LiveCheckStatusPanel settings={settings} />

      {spend ? (
        <SpendTelemetryGrid
          spend={spend}
          settings={settings}
          dailyLimit={dailyLimit}
          monthlyLimit={monthlyLimit}
        />
      ) : null}

      {testResult ? <ConnectionTestBanner testResult={testResult} /> : null}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={save.isPending}
            onClick={() => save.mutate()}
          >
            {save.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save Settings
          </button>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={testConn.isPending}
            onClick={() => testConn.mutate()}
          >
            {testConn.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Test Connection (Non-Billable)
          </button>
        </div>

        {data?.configured && data.source !== "environment" ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm text-error"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove
          </button>
        ) : null}
      </div>
    </div>
  );
}
