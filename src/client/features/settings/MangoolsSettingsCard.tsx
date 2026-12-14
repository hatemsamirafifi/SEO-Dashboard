/* eslint-disable eslint/complexity, eslint/max-lines, eslint/max-lines-per-function */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Clock,
  Gauge,
  Key,
  Layers,
  Loader2,
  RefreshCw,
  Save,
  Shield,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  getMangoolsSettings,
  removeMangoolsSettingsFn,
  saveMangoolsSettingsFn,
  testMangoolsConnectionFn,
  type MangoolsConnectionTestResult,
} from "@/serverFunctions/mangoolsSettings";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import { formatSource } from "./DataforseoSettingsParts";
import { formatCircuitRetryAfter } from "./ProviderCircuitStatus";

export function MangoolsSettingsCard({ projectId }: { projectId?: string }) {
  const queryClient = useQueryClient();
  const queryKey = ["mangoolsSettings", projectId ?? null];

  const query = useQuery({
    queryKey,
    queryFn: () => getMangoolsSettings({ data: { projectId } }),
  });

  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [circuitBreaker, setCircuitBreaker] = useState(true);
  const [priority, setPriority] = useState(2);

  // Independent feature switches (all disabled by default)
  const [kdCalc, setKdCalc] = useState(false);
  const [serpCompetitors, setSerpCompetitors] = useState(false);
  const [linkMiner, setLinkMiner] = useState(false);
  const [siteProfiler, setSiteProfiler] = useState(false);
  const [compKeywords, setCompKeywords] = useState(false);
  const [keywordGap, setKeywordGap] = useState(false);

  // Credit & pool management limits
  const [dailyLimit, setDailyLimit] = useState(50);
  const [monthlyLimit, setMonthlyLimit] = useState(500);
  const [serpDailyLimit, setSerpDailyLimit] = useState(25);
  const [serpMonthlyLimit, setSerpMonthlyLimit] = useState(250);
  const [keywordDailyLimit, setKeywordDailyLimit] = useState(25);
  const [keywordMonthlyLimit, setKeywordMonthlyLimit] = useState(250);
  const [siteDailyLimit, setSiteDailyLimit] = useState(25);
  const [siteMonthlyLimit, setSiteMonthlyLimit] = useState(250);
  const [backlinkRowsDailyLimit, setBacklinkRowsDailyLimit] = useState(500);
  const [backlinkRowsMonthlyLimit, setBacklinkRowsMonthlyLimit] =
    useState(5000);
  const [maxBacklinkRows, setMaxBacklinkRows] = useState(50);
  const [maxGapCompetitors, setMaxGapCompetitors] = useState(5);
  const [cacheTtlHours, setCacheTtlHours] = useState(24);

  const [testResult, setTestResult] =
    useState<MangoolsConnectionTestResult | null>(null);

  useEffect(() => {
    if (!query.data) return;
    const d = query.data;
    const effEnabled = d.override?.enabled ?? d.enabled;
    setEnabled(effEnabled);
    setCircuitBreaker(
      d.override?.circuitBreakerEnabled ?? d.circuitBreakerEnabled,
    );
    setPriority(d.override?.priority ?? d.priority);

    const f = d.override?.featureFlags ?? d.featureFlags;
    if (f) {
      setKdCalc(f.kdCalculation ?? false);
      setSerpCompetitors(f.serpCompetitors ?? false);
      setLinkMiner(f.linkMinerBacklinks ?? false);
      setSiteProfiler(f.siteProfilerDomainOverview ?? false);
      setCompKeywords(f.competitorKeywords ?? false);
      setKeywordGap(f.keywordGap ?? false);
    }

    const c = d.override?.creditSettings ?? d.creditSettings;
    if (c) {
      setDailyLimit(c.dailySpendLimit ?? 50);
      setMonthlyLimit(c.monthlySpendLimit ?? 500);
      setSerpDailyLimit(c.serpDailyLimit ?? 25);
      setSerpMonthlyLimit(c.serpMonthlyLimit ?? 250);
      setKeywordDailyLimit(c.keywordDailyLimit ?? 25);
      setKeywordMonthlyLimit(c.keywordMonthlyLimit ?? 250);
      setSiteDailyLimit(c.siteDailyLimit ?? 25);
      setSiteMonthlyLimit(c.siteMonthlyLimit ?? 250);
      setBacklinkRowsDailyLimit(c.backlinkRowsDailyLimit ?? 500);
      setBacklinkRowsMonthlyLimit(c.backlinkRowsMonthlyLimit ?? 5000);
      setMaxBacklinkRows(c.maxBacklinkRowsPerRequest ?? 50);
      setMaxGapCompetitors(c.maxCompetitorsKeywordGap ?? 5);
      setCacheTtlHours(
        Math.max(24, Math.round((c.cacheTtlSeconds ?? 86400) / 3600)),
      );
    }

    setApiKey("");
  }, [query.data]);

  const save = useMutation({
    mutationFn: async () => {
      return saveMangoolsSettingsFn({
        data: {
          projectId,
          patch: {
            apiKey: apiKey.trim() || undefined,
            enabled,
            circuitBreakerEnabled: circuitBreaker,
            maxRetries: 0,
            priority,
            featureFlags: {
              masterEnabled: enabled,
              kdCalculation: kdCalc,
              serpCompetitors: serpCompetitors,
              linkMinerBacklinks: linkMiner,
              siteProfilerDomainOverview: siteProfiler,
              competitorKeywords: compKeywords,
              keywordGap: keywordGap,
            },
            creditSettings: {
              dailySpendLimit: dailyLimit,
              monthlySpendLimit: monthlyLimit,
              serpDailyLimit,
              serpMonthlyLimit,
              keywordDailyLimit,
              keywordMonthlyLimit,
              siteDailyLimit,
              siteMonthlyLimit,
              backlinkRowsDailyLimit,
              backlinkRowsMonthlyLimit,
              maxBacklinkRowsPerRequest: maxBacklinkRows,
              maxCompetitorsKeywordGap: maxGapCompetitors,
              cacheTtlSeconds: Math.max(86400, cacheTtlHours * 3600),
            },
          },
        },
      });
    },
    onSuccess: async () => {
      toast.success("Mangools settings saved successfully");
      setApiKey("");
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) =>
      toast.error(
        getStandardErrorMessage(err, "Failed to save Mangools settings"),
      ),
  });

  const remove = useMutation({
    mutationFn: async () => removeMangoolsSettingsFn({ data: { projectId } }),
    onSuccess: async () => {
      toast.success("Mangools settings override removed");
      setApiKey("");
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) =>
      toast.error(getStandardErrorMessage(err, "Failed to remove settings")),
  });

  const testConnection = useMutation({
    mutationFn: async () =>
      testMangoolsConnectionFn({
        data: { projectId, apiKey: apiKey.trim() || undefined },
      }),
    onSuccess: async (res) => {
      setTestResult(res);
      if (res.ok) {
        toast.success(
          `Mangools connected: ${res.serpsRemaining ?? 0} SERP lookups remaining`,
        );
      } else {
        toast.error(`Mangools connection failed: ${res.reason}`);
      }
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) =>
      toast.error(
        getStandardErrorMessage(err, "Mangools connection test failed"),
      ),
  });

  if (query.isPending) {
    return (
      <div className="rounded-box border border-base-300 p-6 flex justify-center">
        <span className="loading loading-spinner loading-md text-primary" />
      </div>
    );
  }

  const data = query.data;
  const quotas = testResult?.quotas ?? data?.quotas;
  const localSpend = data?.localSpend;
  const usageHistory = data?.usageHistory ?? [];

  return (
    <div
      dir="auto"
      className="rounded-box border border-base-300 bg-base-100 p-4 sm:p-5 space-y-6 shadow-sm min-w-0"
      data-testid="mangools-settings-card"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-base-200 pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-bold">Mangools SEO Intelligence</h3>
            <span
              className={`badge badge-sm ${
                enabled ? "badge-success" : "badge-ghost"
              }`}
            >
              {enabled ? "Active" : "Disabled"}
            </span>
            {data?.scope === "project" && (
              <span className="badge badge-sm badge-outline">
                Project Override
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-base-content/70">
            KWFinder (KD &amp; SERP competitors), LinkMiner (Backlinks), and
            SiteProfiler (Domain Overview). All billable actions stay disabled
            unless explicitly enabled.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <label className="label cursor-pointer gap-2">
            <span className="text-sm font-medium">Master Switch</span>
            <input
              type="checkbox"
              className="toggle toggle-primary toggle-sm"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              aria-label="Mangools master enable"
              data-testid="mangools-master-toggle"
            />
          </label>
        </div>
      </div>

      {/* Status & Diagnostics Strip */}
      <div className="grid grid-cols-1 gap-3 rounded-lg bg-base-200/60 p-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <span className="block text-base-content/50">Connection Status</span>
          <span
            className={`font-semibold ${
              testResult?.ok
                ? "text-success"
                : testResult?.reason === "INVALID_CREDENTIALS"
                  ? "text-error"
                  : data?.configured
                    ? "text-info"
                    : "text-base-content/60"
            }`}
          >
            {testResult?.ok
              ? "Connected"
              : testResult?.reason
                ? testResult.reason.replace(/_/g, " ")
                : data?.configured
                  ? "Configured"
                  : "Not configured"}
          </span>
        </div>

        <div>
          <span className="block text-base-content/50">
            Configuration Source
          </span>
          <span>{formatSource(data?.source ?? "none")}</span>
        </div>

        <div>
          <span className="block text-base-content/50">
            Circuit &amp; Retry Policy
          </span>
          <span>
            {circuitBreaker
              ? data?.circuit.state === "open"
                ? `Tripped (${formatCircuitRetryAfter(data?.circuit.retryAfterMs)})`
                : "Protected · 0 auto-retries"
              : "Circuit off · 0 auto-retries"}
          </span>
        </div>

        <div className="min-w-0">
          <span className="block text-base-content/50">Stored Credential</span>
          <span
            className="font-mono break-all"
            data-testid="mangools-masked-credential"
          >
            {data?.apiKeyMasked ?? "None"}
          </span>
        </div>
      </div>

      {/* API Key Form */}
      <div className="space-y-3">
        <label className="text-sm font-semibold flex items-center gap-2">
          <Key className="size-4 text-primary" />
          Mangools API Token (x-access-token)
        </label>
        <div className="flex flex-col sm:flex-row gap-3">
          <input
            type="password"
            placeholder={
              data?.apiKeyMasked
                ? `Stored key: ${data.apiKeyMasked}`
                : "Paste Mangools API Key..."
            }
            className="input input-bordered input-sm flex-1 font-mono text-xs min-w-0"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="off"
            data-testid="mangools-api-key-input"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-sm btn-outline gap-1.5"
              onClick={() => testConnection.mutate()}
              disabled={testConnection.isPending}
              data-testid="mangools-test-connection-btn"
            >
              {testConnection.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              Test Connection
            </button>

            {data?.override && (
              <button
                type="button"
                className="btn btn-sm btn-ghost text-error gap-1.5"
                onClick={() => remove.mutate()}
                disabled={remove.isPending}
                title="Remove override"
              >
                <Trash2 className="size-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Quota Dashboard (Welcome vs Daily Pool Separation) */}
      {quotas && (
        <div
          className="rounded-lg border border-base-200 bg-base-200/40 p-4 space-y-3"
          data-testid="mangools-quota-dashboard"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
              <Gauge className="size-4 text-primary" />
              Mangools Quota Pools
              {quotas.highestPlan ? (
                <span className="badge badge-xs badge-outline">
                  {quotas.highestPlan}
                </span>
              ) : null}
            </h4>
            {quotas.resetAt && (
              <span className="text-[11px] text-base-content/60">
                Daily reset: {new Date(quotas.resetAt).toLocaleString()}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-center">
            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[11px] text-base-content/60">
                SERP Lookups
              </span>
              <span className="text-base font-bold text-primary tabular-nums block">
                {quotas.serpsRemaining} / {quotas.serpsLimit}
              </span>
              {quotas.pools?.serps ? (
                <span className="block text-[10px] text-base-content/60">
                  Welcome: {quotas.pools.serps.welcomeRemaining} · Daily:{" "}
                  {quotas.pools.serps.dailyRemaining}
                </span>
              ) : null}
            </div>

            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[11px] text-base-content/60">
                Keyword Lookups
              </span>
              <span className="text-base font-bold text-secondary tabular-nums block">
                {quotas.keywordsRemaining} / {quotas.keywordsLimit}
              </span>
              {quotas.pools?.keywords ? (
                <span className="block text-[10px] text-base-content/60">
                  Welcome: {quotas.pools.keywords.welcomeRemaining} · Daily:{" "}
                  {quotas.pools.keywords.dailyRemaining}
                </span>
              ) : null}
            </div>

            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[11px] text-base-content/60">
                Backlink Rows
              </span>
              <span className="text-base font-bold text-accent tabular-nums block">
                {quotas.linksRemaining} / {quotas.linksLimit}
              </span>
              <span className="block text-[10px] text-base-content/60">
                Up to 500 rows/page · billed at the account row multiplier
              </span>
            </div>

            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[11px] text-base-content/60">
                SiteProfiler Overview
              </span>
              <span className="text-base font-bold tabular-nums block">
                {quotas.sitesRemaining} / {quotas.sitesLimit}
              </span>
              <span className="block text-[10px] text-base-content/60">
                1 lookup / overview
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Bounded Cache & Request Telemetry */}
      {data?.cacheTelemetry && (
        <div
          className="rounded-lg border border-base-200 bg-base-200/40 p-4 space-y-3"
          data-testid="mangools-cache-telemetry"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
              <Gauge className="size-4 text-info" />
              Cache &amp; Request Telemetry
              <span className="badge badge-xs badge-ghost">
                day {data.cacheTelemetry.dayKey}
              </span>
            </h4>
            <span className="text-[11px] text-base-content/60">
              Bounded counters · cache hits never insert usage-event rows
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-center">
            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[10px] text-base-content/60">
                Cache Hits (0 credits)
              </span>
              <span
                className="text-base font-bold text-success tabular-nums block"
                data-testid="mangools-tel-cache-hits"
              >
                {data.cacheTelemetry.cacheHits}
              </span>
            </div>
            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[10px] text-base-content/60">
                Provider Requests Avoided
              </span>
              <span
                className="text-base font-bold text-success tabular-nums block"
                data-testid="mangools-tel-avoided"
              >
                {data.cacheTelemetry.avoidedProviderRequests}
              </span>
            </div>
            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[10px] text-base-content/60">
                Logical Lookups
              </span>
              <span className="text-base font-bold tabular-nums block">
                {data.cacheTelemetry.logicalLookups}
              </span>
            </div>
            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[10px] text-base-content/60">
                Upstream Requests
              </span>
              <span className="text-base font-bold tabular-nums block">
                {data.cacheTelemetry.upstreamRequests}
              </span>
            </div>
            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[10px] text-base-content/60">
                Billable Requests
              </span>
              <span className="text-base font-bold text-error tabular-nums block">
                {data.cacheTelemetry.billableRequests}
              </span>
            </div>
            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[10px] text-base-content/60">
                Estimated Units (reserved)
              </span>
              <span className="text-base font-bold text-warning tabular-nums block">
                {data.cacheTelemetry.estimatedUnits}
              </span>
            </div>
            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[10px] text-base-content/60">
                Observed Units (snapshots)
              </span>
              <span className="text-base font-bold tabular-nums block">
                {data.cacheTelemetry.observedUnits}
              </span>
            </div>
            <div className="rounded bg-base-100 p-2.5 shadow-xs space-y-1">
              <span className="block text-[10px] text-base-content/60">
                Actual Quota Units (verified)
              </span>
              <span className="text-base font-bold tabular-nums block">
                {data.cacheTelemetry.actualQuotaUnits}
              </span>
            </div>
          </div>

          <p className="text-[11px] text-base-content/60">
            Cross-check: reservation ledger units today{" "}
            <span className="font-mono">
              {data.cacheTelemetry.ledgerUnitsToday}
            </span>{" "}
            · bounded usage-event sample today:{" "}
            <span className="font-mono">
              {data.cacheTelemetry.ledgerBillableEvents} billable
            </span>{" "}
            /{" "}
            <span className="font-mono">
              {data.cacheTelemetry.ledgerCacheHitEvents} cache-hit
            </span>{" "}
            events.
            {data.cacheTelemetry.estimatedUnits !==
            data.cacheTelemetry.actualQuotaUnits ? (
              <span className="text-warning">
                {" "}
                Estimated vs verified units differ — check uncertain
                reservations below.
              </span>
            ) : null}
          </p>
        </div>
      )}

      {/* Independent Feature Switches */}
      <div className="space-y-3">
        <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
          <Layers className="size-4 text-primary" />
          Independent Feature Switches (Disabled by default)
        </h4>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          <label className="flex items-center justify-between gap-2 rounded-lg border border-base-200 bg-base-100 p-3 hover:bg-base-200/40 cursor-pointer">
            <div className="min-w-0">
              <span className="text-xs font-semibold block">
                KD Calculation
              </span>
              <span className="text-[11px] text-base-content/60">
                On-demand keyword difficulty (1 SERP credit)
              </span>
            </div>
            <input
              type="checkbox"
              className="toggle toggle-primary toggle-sm shrink-0"
              checked={kdCalc}
              onChange={(e) => setKdCalc(e.target.checked)}
              aria-label="Enable On-demand KD Calculation"
            />
          </label>

          <label className="flex items-center justify-between gap-2 rounded-lg border border-base-200 bg-base-100 p-3 hover:bg-base-200/40 cursor-pointer">
            <div className="min-w-0">
              <span className="text-xs font-semibold block">
                SERP Competitors
              </span>
              <span className="text-[11px] text-base-content/60">
                DA, PA, CF, TF, LPS &amp; EV SERP metrics
              </span>
            </div>
            <input
              type="checkbox"
              className="toggle toggle-primary toggle-sm shrink-0"
              checked={serpCompetitors}
              onChange={(e) => setSerpCompetitors(e.target.checked)}
              aria-label="Enable SERP Competitor Analysis"
            />
          </label>

          <label className="flex items-center justify-between gap-2 rounded-lg border border-base-200 bg-base-100 p-3 hover:bg-base-200/40 cursor-pointer">
            <div className="min-w-0">
              <span className="text-xs font-semibold block">
                LinkMiner Backlinks
              </span>
              <span className="text-[11px] text-base-content/60">
                Backlinks profile &amp; referring domains
              </span>
            </div>
            <input
              type="checkbox"
              className="toggle toggle-primary toggle-sm shrink-0"
              checked={linkMiner}
              onChange={(e) => setLinkMiner(e.target.checked)}
              aria-label="Enable LinkMiner Backlinks"
            />
          </label>

          <label className="flex items-center justify-between gap-2 rounded-lg border border-base-200 bg-base-100 p-3 hover:bg-base-200/40 cursor-pointer">
            <div className="min-w-0">
              <span className="text-xs font-semibold block">
                SiteProfiler Overview
              </span>
              <span className="text-[11px] text-base-content/60">
                Domain authority, top content, traffic
              </span>
            </div>
            <input
              type="checkbox"
              className="toggle toggle-primary toggle-sm shrink-0"
              checked={siteProfiler}
              onChange={(e) => setSiteProfiler(e.target.checked)}
              aria-label="Enable SiteProfiler Overview"
            />
          </label>

          <label className="flex items-center justify-between gap-2 rounded-lg border border-base-200 bg-base-100 p-3 hover:bg-base-200/40 cursor-pointer">
            <div className="min-w-0">
              <span className="text-xs font-semibold block">
                Competitor Keywords
              </span>
              <span className="text-[11px] text-base-content/60">
                Organic keywords ranked by competitors
              </span>
            </div>
            <input
              type="checkbox"
              className="toggle toggle-primary toggle-sm shrink-0"
              checked={compKeywords}
              onChange={(e) => setCompKeywords(e.target.checked)}
              aria-label="Enable Competitor Keywords"
            />
          </label>

          <label className="flex items-center justify-between gap-2 rounded-lg border border-base-200 bg-base-100 p-3 hover:bg-base-200/40 cursor-pointer">
            <div className="min-w-0">
              <span className="text-xs font-semibold block">Keyword Gap</span>
              <span className="text-[11px] text-base-content/60">
                Competitor gaps (1 keyword credit/comp)
              </span>
            </div>
            <input
              type="checkbox"
              className="toggle toggle-primary toggle-sm shrink-0"
              checked={keywordGap}
              onChange={(e) => setKeywordGap(e.target.checked)}
              aria-label="Enable Keyword Gap"
            />
          </label>
        </div>
      </div>

      {/* Per-Pool & Operational Budgets */}
      <div className="space-y-4">
        <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
          <Shield className="size-4 text-primary" />
          Per-Pool Budgets, Bounds &amp; Cache TTL
        </h4>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="label py-1">
              <span className="text-xs">SERP Daily Limit</span>
            </label>
            <input
              type="number"
              min={1}
              max={5000}
              className="input input-bordered input-sm w-full text-xs"
              value={serpDailyLimit}
              onChange={(e) => setSerpDailyLimit(Number(e.target.value))}
            />
          </div>
          <div>
            <label className="label py-1">
              <span className="text-xs">SERP Monthly Limit</span>
            </label>
            <input
              type="number"
              min={1}
              max={50000}
              className="input input-bordered input-sm w-full text-xs"
              value={serpMonthlyLimit}
              onChange={(e) => setSerpMonthlyLimit(Number(e.target.value))}
            />
          </div>
          <div>
            <label className="label py-1">
              <span className="text-xs">Keyword Daily Limit</span>
            </label>
            <input
              type="number"
              min={1}
              max={5000}
              className="input input-bordered input-sm w-full text-xs"
              value={keywordDailyLimit}
              onChange={(e) => setKeywordDailyLimit(Number(e.target.value))}
            />
          </div>
          <div>
            <label className="label py-1">
              <span className="text-xs">Keyword Monthly Limit</span>
            </label>
            <input
              type="number"
              min={1}
              max={50000}
              className="input input-bordered input-sm w-full text-xs"
              value={keywordMonthlyLimit}
              onChange={(e) => setKeywordMonthlyLimit(Number(e.target.value))}
            />
          </div>

          <div>
            <label className="label py-1">
              <span className="text-xs">Site Daily Limit</span>
            </label>
            <input
              type="number"
              min={1}
              max={5000}
              className="input input-bordered input-sm w-full text-xs"
              value={siteDailyLimit}
              onChange={(e) => setSiteDailyLimit(Number(e.target.value))}
            />
          </div>
          <div>
            <label className="label py-1">
              <span className="text-xs">Site Monthly Limit</span>
            </label>
            <input
              type="number"
              min={1}
              max={50000}
              className="input input-bordered input-sm w-full text-xs"
              value={siteMonthlyLimit}
              onChange={(e) => setSiteMonthlyLimit(Number(e.target.value))}
            />
          </div>
          <div>
            <label className="label py-1">
              <span className="text-xs">Backlink Rows Daily Limit</span>
            </label>
            <input
              type="number"
              min={10}
              max={50000}
              className="input input-bordered input-sm w-full text-xs"
              value={backlinkRowsDailyLimit}
              onChange={(e) =>
                setBacklinkRowsDailyLimit(Number(e.target.value))
              }
            />
          </div>
          <div>
            <label className="label py-1">
              <span className="text-xs">Backlink Rows Monthly Limit</span>
            </label>
            <input
              type="number"
              min={10}
              max={500000}
              className="input input-bordered input-sm w-full text-xs"
              value={backlinkRowsMonthlyLimit}
              onChange={(e) =>
                setBacklinkRowsMonthlyLimit(Number(e.target.value))
              }
            />
          </div>

          <div>
            <label className="label py-1">
              <span className="text-xs">
                Lookup Daily Cap (SERP + Keyword + Site)
              </span>
            </label>
            <input
              type="number"
              min={1}
              max={10000}
              className="input input-bordered input-sm w-full text-xs"
              value={dailyLimit}
              onChange={(e) => setDailyLimit(Number(e.target.value))}
            />
          </div>
          <div>
            <label className="label py-1">
              <span className="text-xs">
                Lookup Monthly Cap (SERP + Keyword + Site)
              </span>
            </label>
            <input
              type="number"
              min={1}
              max={100000}
              className="input input-bordered input-sm w-full text-xs"
              value={monthlyLimit}
              onChange={(e) => setMonthlyLimit(Number(e.target.value))}
            />
          </div>
          <div>
            <label className="label py-1">
              <span className="text-xs">
                Display Backlink Rows/Req (display slice only)
              </span>
            </label>
            <input
              type="number"
              min={10}
              max={500}
              className="input input-bordered input-sm w-full text-xs"
              value={maxBacklinkRows}
              onChange={(e) => setMaxBacklinkRows(Number(e.target.value))}
            />
          </div>
          <div>
            <label className="label py-1">
              <span className="text-xs">Max Keyword Gap Competitors</span>
            </label>
            <input
              type="number"
              min={1}
              max={5}
              className="input input-bordered input-sm w-full text-xs"
              value={maxGapCompetitors}
              onChange={(e) => setMaxGapCompetitors(Number(e.target.value))}
            />
          </div>
          <div>
            <label className="label py-1">
              <span className="text-xs">Cache TTL (hours, min 24h)</span>
            </label>
            <input
              type="number"
              min={24}
              max={720}
              className="input input-bordered input-sm w-full text-xs"
              value={cacheTtlHours}
              onChange={(e) => setCacheTtlHours(Number(e.target.value))}
            />
          </div>
        </div>

        {/* Budget category separation explainer */}
        <p className="text-[11px] text-base-content/60 bg-base-200/50 p-2.5 rounded">
          <strong>Separated budget categories:</strong> the Lookup caps cover
          SERP + Keyword + Site lookups only (1 unit per lookup, multiplied per
          account plan). LinkMiner backlink rows run on their own
          <strong> independent row-unit budgets</strong> above and are never
          charged against the lookup caps. Each request still reserves the
          account-aware worst-case page
          (500&nbsp;rows&nbsp;&times;&nbsp;multiplier); the displayed
          rows/request is a UI display slice only and never reduces billing.
        </p>

        {/* Local Spend & Usage History */}
        {localSpend ? (
          <div className="rounded-lg border border-base-200 bg-base-200/30 p-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold flex items-center gap-1.5">
                <Clock className="size-3.5 text-primary" />
                Local Organization Spend Today / Month
              </span>
              <span className="font-mono text-[11px] text-base-content/70 space-y-0.5 text-right">
                <span className="block">
                  Lookup · today {localSpend.byCategory.lookup.dailySpent} spent
                  / {localSpend.byCategory.lookup.dailyReserved} reserved /{" "}
                  {localSpend.byCategory.lookup.dailyUncertain} uncertain ·
                  month {localSpend.byCategory.lookup.monthlySpent}
                </span>
                <span className="block">
                  Backlink rows · today{" "}
                  {localSpend.byCategory.backlinks.dailySpent} spent /{" "}
                  {localSpend.byCategory.backlinks.dailyReserved} reserved /{" "}
                  {localSpend.byCategory.backlinks.dailyUncertain} uncertain ·
                  month {localSpend.byCategory.backlinks.monthlySpent}
                </span>
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
              <div className="rounded bg-base-100 p-2">
                SERPs: {localSpend.byPool.serps.dailySpent}/
                {localSpend.byPool.serps.monthlySpent}
              </div>
              <div className="rounded bg-base-100 p-2">
                Keywords: {localSpend.byPool.keywords.dailySpent}/
                {localSpend.byPool.keywords.monthlySpent}
              </div>
              <div className="rounded bg-base-100 p-2">
                Sites: {localSpend.byPool.sites.dailySpent}/
                {localSpend.byPool.sites.monthlySpent}
              </div>
              <div className="rounded bg-base-100 p-2">
                Backlink rows (units): {localSpend.byPool.links.dailySpent}/
                {localSpend.byPool.links.monthlySpent}
              </div>
            </div>

            {usageHistory.length > 0 ? (
              <div className="overflow-x-auto pt-1">
                <table className="table table-xs w-full">
                  <thead>
                    <tr className="text-[11px] text-base-content/60">
                      <th>Time</th>
                      <th>Pool</th>
                      <th>Source</th>
                      <th className="text-right">Units</th>
                      <th>Status</th>
                      <th>Summary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usageHistory.slice(0, 10).map((ev) => (
                      <tr key={ev.id}>
                        <td className="whitespace-nowrap text-[11px] font-mono">
                          {new Date(ev.createdAt).toLocaleString()}
                        </td>
                        <td className="font-mono text-[11px]">{ev.poolName}</td>
                        <td className="text-[11px]">
                          {ev.cacheHit ? "cache" : ev.chargeSource}
                        </td>
                        <td className="text-right font-mono text-[11px]">
                          {ev.unitsConsumed}
                        </td>
                        <td>
                          <span className="badge badge-xs badge-ghost">
                            {ev.status}
                          </span>
                        </td>
                        <td className="text-[11px] max-w-[260px] truncate">
                          {ev.summary}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-[11px] text-base-content/50">
                No Mangools billable or cached activity recorded yet for this
                organization.
              </p>
            )}
          </div>
        ) : null}

        <div className="text-[11px] text-base-content/60 bg-base-200/50 p-2.5 rounded">
          <strong>Mandatory Confirmation &amp; Zero Retries:</strong> Uncached
          billable Mangools requests require explicit operator confirmation and
          a server-issued single-use token. Zero automatic retries occur on any
          error or timeout.
        </div>
      </div>

      {/* Save Button */}
      <div className="flex items-center justify-end gap-3 pt-3 border-t border-base-200">
        <button
          type="button"
          className="btn btn-sm btn-primary gap-1.5"
          onClick={() => save.mutate()}
          disabled={save.isPending}
          data-testid="mangools-save-settings-btn"
        >
          {save.isPending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Save className="size-3.5" />
          )}
          Save Mangools Settings
        </button>
      </div>
    </div>
  );
}
