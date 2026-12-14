/* eslint-disable eslint/max-lines, eslint/max-lines-per-function, complexity, eslint/complexity */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RefreshCw, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  getSerpProviderSettings,
  removeSerpProviderSettingsFn,
  saveSerpProviderSettingsFn,
  testSerpProviderConnectionFn,
  type SerpProviderConnectionTestResult,
} from "@/serverFunctions/serpProviderSettings";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import { formatSource } from "./DataforseoSettingsParts";
import { formatCircuitRetryAfter } from "./ProviderCircuitStatus";

export function AdditionalSerpProviderCard({
  provider,
  projectId,
}: {
  provider: "serper" | "zenserp";
  projectId?: string;
}) {
  const label = provider === "serper" ? "Serper.dev" : "Zenserp";
  const queryClient = useQueryClient();
  const queryKey = ["serpProviderSettings", provider, projectId ?? null];
  const query = useQuery({
    queryKey,
    queryFn: () => getSerpProviderSettings({ data: { provider, projectId } }),
  });
  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [circuitBreaker, setCircuitBreaker] = useState(true);
  const [retries, setRetries] = useState(2);
  const [priority, setPriority] = useState(provider === "serper" ? 2 : 3);
  const [googleSearch, setGoogleSearch] = useState(true);
  const [autocompleteDiscovery, setAutocompleteDiscovery] = useState(false);
  const [relatedSearchesDiscovery, setRelatedSearchesDiscovery] =
    useState(false);
  const [peopleAlsoAskDiscovery, setPeopleAlsoAskDiscovery] = useState(false);
  const [dailyLimit, setDailyLimit] = useState(50);
  const [monthlyLimit, setMonthlyLimit] = useState(500);
  const [maxRequestsPerAction, setMaxRequestsPerAction] = useState(1);
  const [cacheTtlHours, setCacheTtlHours] = useState(24);
  const [test, setTest] = useState<SerpProviderConnectionTestResult | null>(
    null,
  );
  const [lastTested, setLastTested] = useState<Date | null>(null);

  useEffect(() => {
    if (!query.data) return;
    setEnabled(query.data.override?.enabled ?? query.data.enabled);
    setCircuitBreaker(
      query.data.override?.circuitBreakerEnabled ??
        query.data.circuitBreakerEnabled,
    );
    setRetries(query.data.override?.maxRetries ?? query.data.maxRetries);
    setPriority(query.data.override?.priority ?? query.data.priority);
    if (provider === "serper") {
      const ff = query.data.override?.featureFlags ?? query.data.featureFlags;
      if (ff) {
        setGoogleSearch(ff.googleSearch);
        setAutocompleteDiscovery(ff.autocompleteDiscovery);
        setRelatedSearchesDiscovery(ff.relatedSearchesDiscovery);
        setPeopleAlsoAskDiscovery(ff.peopleAlsoAskDiscovery);
      }
      const cs =
        query.data.override?.creditSettings ?? query.data.creditSettings;
      if (cs) {
        setDailyLimit(cs.dailyLimit);
        setMonthlyLimit(cs.monthlyLimit);
        setMaxRequestsPerAction(cs.maxRequestsPerAction);
        setCacheTtlHours(Math.max(1, Math.round(cs.cacheTtlSeconds / 3600)));
      }
    }
    setApiKey("");
  }, [query.data, provider]);

  const save = useMutation({
    mutationFn: () =>
      saveSerpProviderSettingsFn({
        data: {
          provider,
          projectId,
          patch: {
            apiKey: apiKey || undefined,
            enabled,
            circuitBreakerEnabled: circuitBreaker,
            maxRetries: retries,
            priority,
            ...(provider === "serper"
              ? {
                  featureFlags: {
                    googleSearch,
                    autocompleteDiscovery,
                    relatedSearchesDiscovery,
                    peopleAlsoAskDiscovery,
                  },
                  creditSettings: {
                    dailyLimit,
                    monthlyLimit,
                    maxRequestsPerAction,
                    cacheTtlSeconds: Math.max(3600, cacheTtlHours * 3600),
                  },
                }
              : {}),
          },
        },
      }),
    onSuccess: async () => {
      toast.success(`${label} settings saved`);
      setApiKey("");
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) =>
      toast.error(getStandardErrorMessage(error, `Failed to save ${label}`)),
  });
  const remove = useMutation({
    mutationFn: () =>
      removeSerpProviderSettingsFn({ data: { provider, projectId } }),
    onSuccess: async () => {
      toast.success(`${label} override removed`);
      setApiKey("");
      await queryClient.invalidateQueries({ queryKey });
    },
  });
  const connection = useMutation({
    mutationFn: () =>
      testSerpProviderConnectionFn({
        data: { provider, projectId, apiKey: apiKey || undefined },
      }),
    onSuccess: async (result) => {
      setTest(result);
      setLastTested(new Date());
      if (result.ok) {
        toast.success(`${label} connected`);
      } else {
        toast.error(`${label}: ${result.reason}`);
      }
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) =>
      toast.error(getStandardErrorMessage(error, `Failed to test ${label}`)),
  });

  if (query.isPending)
    return (
      <div className="rounded-box border border-base-300 p-5">
        <span className="loading loading-spinner loading-sm" />
      </div>
    );
  const data = query.data;
  return (
    <div className="rounded-box border border-base-300 bg-base-100 p-5 space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="font-semibold">{label}</h3>
          <p className="mt-1 text-xs text-base-content/60">
            Google organic SERP fallback provider. Actual USD cost is not
            available from search responses.
          </p>
        </div>
        <span className="badge badge-outline h-auto whitespace-nowrap py-1">
          Priority {priority}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 rounded-lg bg-base-200/50 p-3 text-xs sm:grid-cols-5">
        <div>
          <span className="block text-base-content/50">Status</span>
          <span className={test?.ok ? "text-success" : ""}>
            {data?.circuit.state === "open"
              ? "Temporarily bypassed"
              : test
                ? test.ok
                  ? "Connected"
                  : test.reason.replaceAll("_", " ")
                : data?.configured
                  ? "Configured"
                  : "Not configured"}
          </span>
        </div>
        <div>
          <span className="block text-base-content/50">Enabled</span>
          {enabled ? "Yes" : "No"}
        </div>
        <div>
          <span className="block text-base-content/50">Runtime status</span>
          {!circuitBreaker ? (
            <span>Circuit protection disabled</span>
          ) : data?.circuit.state === "open" ? (
            <span className="text-warning">
              Temporarily bypassed ·{" "}
              {formatCircuitRetryAfter(data.circuit.retryAfterMs)}
            </span>
          ) : (
            "Available"
          )}
        </div>
        <div>
          <span className="block text-base-content/50">Credential source</span>
          {formatSource(data?.source)}
        </div>
        <div>
          <span className="block text-base-content/50">Last tested</span>
          {lastTested
            ? lastTested.toLocaleTimeString()
            : data?.lastVerifiedAt
              ? new Date(data.lastVerifiedAt).toLocaleString()
              : "Not tested"}
        </div>
      </div>

      {provider === "serper" && (
        <div className="space-y-4 rounded-xl border border-base-200 bg-base-200/30 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-base-content/70">
              Serper Discovery &amp; Credit Controls
            </h4>
            {data?.accountSpend && (
              <span className="text-[11px] text-base-content/70">
                Account today: {data.accountSpend.dailySpent} spent ·{" "}
                {data.accountSpend.dailyReserved} reserved ·{" "}
                {data.accountSpend.dailyUncertain} uncertain | Month:{" "}
                {data.accountSpend.monthlySpent} (Search{" "}
                {data.accountSpend.searchConsumption} · AC{" "}
                {data.accountSpend.autocompleteConsumption} · Test{" "}
                {data.accountSpend.connectionTestConsumption})
              </span>
            )}
            {typeof data?.uncertainReservationsCount === "number" &&
              data.uncertainReservationsCount > 0 && (
                <span className="badge badge-warning badge-xs">
                  {data.uncertainReservationsCount} uncertain reservation(s)
                </span>
              )}
          </div>
          {data?.balanceNote && (
            <p className="text-[11px] text-base-content/60">
              {data.balanceNote}
            </p>
          )}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                className="toggle toggle-primary toggle-xs"
                checked={googleSearch}
                onChange={(e) => setGoogleSearch(e.target.checked)}
              />
              Google Search / SERP
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                className="toggle toggle-primary toggle-xs"
                checked={autocompleteDiscovery}
                onChange={(e) => setAutocompleteDiscovery(e.target.checked)}
              />
              Autocomplete / Keyword Discovery
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                className="toggle toggle-primary toggle-xs"
                checked={relatedSearchesDiscovery}
                onChange={(e) => setRelatedSearchesDiscovery(e.target.checked)}
              />
              Related Searches Discovery
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                className="toggle toggle-primary toggle-xs"
                checked={peopleAlsoAskDiscovery}
                onChange={(e) => setPeopleAlsoAskDiscovery(e.target.checked)}
              />
              People Also Ask Discovery
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="block text-[11px] text-base-content/70">
              Daily Cap
              <input
                type="number"
                min={1}
                max={10000}
                value={dailyLimit}
                onChange={(e) => setDailyLimit(Number(e.target.value))}
                className="input input-bordered input-xs mt-1 w-full"
              />
            </label>
            <label className="block text-[11px] text-base-content/70">
              Monthly Cap
              <input
                type="number"
                min={1}
                max={100000}
                value={monthlyLimit}
                onChange={(e) => setMonthlyLimit(Number(e.target.value))}
                className="input input-bordered input-xs mt-1 w-full"
              />
            </label>
            <label className="block text-[11px] text-base-content/70">
              Max Req / Action
              <input
                type="number"
                min={1}
                max={10}
                value={maxRequestsPerAction}
                onChange={(e) =>
                  setMaxRequestsPerAction(Number(e.target.value))
                }
                className="input input-bordered input-xs mt-1 w-full"
              />
            </label>
            <label className="block text-[11px] text-base-content/70">
              Cache TTL (hrs)
              <input
                type="number"
                min={1}
                max={720}
                value={cacheTtlHours}
                onChange={(e) => setCacheTtlHours(Number(e.target.value))}
                className="input input-bordered input-xs mt-1 w-full"
              />
            </label>
          </div>
          {data?.usageHistory && data.usageHistory.length > 0 && (
            <div className="max-h-32 overflow-y-auto rounded border border-base-200 bg-base-100 p-2 text-[11px]">
              {data.usageHistory.slice(0, 5).map((evt) => (
                <div
                  key={evt.id}
                  className="flex items-center justify-between gap-2 border-b border-base-200/60 py-1 last:border-0"
                >
                  <span className="truncate">{evt.summary}</span>
                  <span className="shrink-0 font-mono text-base-content/60">
                    {evt.unitsConsumed}u · {evt.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <label className="block text-xs font-medium">
        API Key
        <input
          type="password"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={data?.apiKeyMasked ?? "Enter API key"}
          autoComplete="new-password"
          className="input input-bordered input-sm mt-1.5 w-full font-mono"
        />
      </label>
      <div className="flex items-center justify-between gap-4">
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            className="toggle toggle-primary toggle-sm"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          Enabled
        </label>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-xs">
            Retries
            <input
              type="number"
              min={0}
              max={5}
              value={retries}
              onChange={(event) =>
                setRetries(Math.min(5, Math.max(0, Number(event.target.value))))
              }
              className="input input-bordered input-sm w-16"
            />
          </label>
          <label className="flex items-center gap-2 text-xs">
            Priority
            <input
              type="number"
              min={1}
              max={3}
              value={priority}
              onChange={(event) => setPriority(Number(event.target.value))}
              className="input input-bordered input-sm w-20"
            />
          </label>
        </div>
      </div>
      <div className="space-y-1">
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            className="toggle toggle-primary toggle-sm"
            checked={circuitBreaker}
            onChange={(event) => setCircuitBreaker(event.target.checked)}
          />
          Circuit breaker
        </label>
        <p className="text-[11px] text-base-content/60 leading-relaxed">
          {circuitBreaker
            ? "Automatically bypass this provider temporarily after repeated or deterministic provider failures."
            : "Circuit protection disabled. OpenSEO will retry this provider on each eligible request before moving to fallback providers."}
        </p>
        <p className="text-[11px] text-base-content/60 leading-relaxed">
          Additional attempts for temporary request failures. Credential,
          account, quota, and configuration errors skip retries and move
          directly to the next provider.
        </p>
      </div>
      <p className="text-[11px] text-warning">
        Connection test may consume one {label}{" "}
        {provider === "serper" ? "query" : "search"}.
      </p>
      <div className="flex flex-wrap justify-between gap-2 border-t border-base-200 pt-4">
        <div className="flex gap-2">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => connection.mutate()}
            disabled={connection.isPending}
          >
            {connection.isPending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}{" "}
            {circuitBreaker && data?.circuit.state === "open"
              ? "Retry now"
              : "Test connection"}
          </button>
          {data?.override && (
            <button
              type="button"
              className="btn btn-ghost btn-sm text-error"
              onClick={() => remove.mutate()}
            >
              <Trash2 className="size-3.5" /> Clear
            </button>
          )}
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => save.mutate()}
          disabled={save.isPending}
        >
          {save.isPending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Save className="size-3.5" />
          )}{" "}
          Save
        </button>
      </div>
    </div>
  );
}
