/* eslint-disable eslint/complexity, eslint/max-lines-per-function */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Clock,
  Coins,
  Globe,
  Info,
  Loader2,
  RefreshCw,
  Sparkles,
  TrendingUp,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import {
  checkMangoolsSiteProfilerStatus,
  fetchMangoolsSiteProfilerOverview,
} from "@/serverFunctions/domain";
import type { SiteProfilerOverviewResult } from "@/server/lib/mangools/types";
import { getStandardErrorMessage } from "@/client/lib/error-messages";

function formatCount(value: number | null | undefined): string {
  return value == null ? "—" : new Intl.NumberFormat().format(value);
}

/** Status of the free "competitors" supplement, when the overview recorded states. */
export function getCompetitorsSupplementStatus(
  data: SiteProfilerOverviewResult,
) {
  return data.supplements?.find((s) => s.key === "competitors") ?? null;
}

function hasExecutedSupplement(
  state: "executed" | "cached" | "unavailable" | "skipped" | "failed",
): boolean {
  return state === "executed" || state === "cached";
}

/**
 * Key metrics grid: DA, PA, Citation/Trust Flow, estimated monthly visits
 * (null renders "—", never 0), backlinks, referring domains, referring IPs,
 * and Alexa Rank explicitly labeled as legacy/historical when present.
 */
export function SiteProfilerMetricsGrid({
  data,
}: {
  data: SiteProfilerOverviewResult;
}) {
  return (
    <div
      className="grid grid-cols-2 gap-3 text-center sm:grid-cols-4"
      data-testid="siteprofiler-metrics-grid"
    >
      <div className="rounded-lg bg-base-200/60 p-3">
        <span className="block text-[11px] text-base-content/60">
          Domain Authority (DA)
        </span>
        <span
          className="text-xl font-bold text-primary"
          data-testid="siteprofiler-da"
        >
          {data.da != null ? `${data.da}/100` : "—"}
        </span>
      </div>

      <div className="rounded-lg bg-base-200/60 p-3">
        <span className="block text-[11px] text-base-content/60">
          Page Authority (PA)
        </span>
        <span
          className="text-xl font-bold text-secondary"
          data-testid="siteprofiler-pa"
        >
          {data.pa != null ? `${data.pa}/100` : "—"}
        </span>
      </div>

      <div className="rounded-lg bg-base-200/60 p-3">
        <span className="block text-[11px] text-base-content/60">
          Citation Flow (CF) / Trust Flow (TF)
        </span>
        <span
          className="text-xl font-bold text-accent"
          data-testid="siteprofiler-flows"
        >
          {data.citationFlow ?? "—"} / {data.trustFlow ?? "—"}
        </span>
      </div>

      <div className="rounded-lg bg-base-200/60 p-3">
        <span className="block text-[11px] text-base-content/60">
          Est. Monthly Traffic
        </span>
        <span
          className="text-xl font-bold text-success"
          data-testid="siteprofiler-traffic"
        >
          {data.estimatedMonthlyVisits != null
            ? data.estimatedMonthlyVisits.toLocaleString()
            : "—"}
        </span>
      </div>

      <div className="rounded-lg bg-base-200/60 p-3">
        <span className="block text-[11px] text-base-content/60">
          Backlinks
        </span>
        <span
          className="text-lg font-bold tabular-nums"
          data-testid="siteprofiler-backlinks"
        >
          {formatCount(data.backlinksCount)}
        </span>
      </div>

      <div className="rounded-lg bg-base-200/60 p-3">
        <span className="block text-[11px] text-base-content/60">
          Referring Domains
        </span>
        <span
          className="text-lg font-bold tabular-nums"
          data-testid="siteprofiler-referring-domains"
        >
          {formatCount(data.referringDomainsCount)}
        </span>
      </div>

      <div className="rounded-lg bg-base-200/60 p-3">
        <span className="block text-[11px] text-base-content/60">
          Referring IPs
        </span>
        <span
          className="text-lg font-bold tabular-nums"
          data-testid="siteprofiler-referring-ips"
        >
          {formatCount(data.referringIpsCount)}
        </span>
      </div>

      <div className="rounded-lg bg-base-200/60 p-3">
        <span className="block text-[11px] text-base-content/60">
          Alexa Rank{" "}
          {data.alexaRank != null ? (
            <span
              className="badge badge-ghost badge-xs text-[9px]"
              data-testid="siteprofiler-alexa-legacy-badge"
            >
              legacy
            </span>
          ) : null}
        </span>
        <span
          className="text-lg font-bold tabular-nums"
          data-testid="siteprofiler-alexa"
        >
          {formatCount(data.alexaRank)}
        </span>
        <span className="block text-[10px] text-base-content/50">
          {data.alexaRank != null
            ? "Historical data (service retired)"
            : "Not available"}
        </span>
      </div>
    </div>
  );
}

/**
 * Top content panel: Arabic/directional URLs render safely via dir/bdi and
 * stay on one line per card on mobile.
 */
export function SiteProfilerTopContentPanel({
  data,
}: {
  data: SiteProfilerOverviewResult;
}) {
  return (
    <div className="rounded-lg border border-base-200 p-3 space-y-2 min-w-0">
      <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
        <TrendingUp className="size-3.5 text-primary" />
        Top Content ({data.topContent.length})
      </h4>
      {data.topContent.length === 0 ? (
        <p className="text-xs text-base-content/50 py-2">
          No top content reported by provider.
        </p>
      ) : (
        <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
          {data.topContent.map((item, idx) => (
            <div
              key={idx}
              className="p-2 rounded bg-base-200/40 text-xs flex items-center justify-between gap-2 min-w-0"
            >
              <div className="min-w-0">
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-primary hover:underline truncate block"
                >
                  <bdi>{item.title || item.url}</bdi>
                </a>
                <span
                  dir="auto"
                  className="text-[11px] text-base-content/50 truncate block break-all"
                >
                  {item.url}
                </span>
              </div>
              <div className="shrink-0 text-right text-[11px] text-base-content/60 font-mono">
                {item.fbShares != null ? (
                  <div>{item.fbShares} shares</div>
                ) : null}
                {item.referringDomains != null ? (
                  <div>{item.referringDomains} ref dom</div>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Organic competitors panel that distinguishes a real "executed run found 0
 * competitors" from supplements that were skipped / unavailable / failed /
 * not acquired, using the overview's recorded supplement states.
 */
export function SiteProfilerCompetitorsPanel({
  data,
}: {
  data: SiteProfilerOverviewResult;
}) {
  const supplement = getCompetitorsSupplementStatus(data);
  const executed = supplement ? hasExecutedSupplement(supplement.state) : false;

  return (
    <div className="rounded-lg border border-base-200 p-3 space-y-2 min-w-0">
      <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
        <Users className="size-3.5 text-secondary" />
        Organic Competitors ({data.competitors.length})
      </h4>
      {data.competitors.length > 0 ? (
        <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
          {data.competitors.map((comp, idx) => (
            <div
              key={idx}
              className="p-2 rounded bg-base-200/40 text-xs flex items-center justify-between gap-2 min-w-0"
            >
              <span
                dir="auto"
                className="font-semibold text-base-content break-all min-w-0"
              >
                <bdi>{comp.domain}</bdi>
              </span>
              <div className="flex items-center gap-3 text-[11px] text-base-content/60 font-mono shrink-0">
                <span>Sim: {Math.round(comp.similarity * 100)}%</span>
                <span>Inter: {comp.intersection}</span>
              </div>
            </div>
          ))}
        </div>
      ) : executed ? (
        <p
          className="text-xs text-base-content/50 py-2"
          data-testid="siteprofiler-competitors-executed-empty"
        >
          0 organic competitors identified.
        </p>
      ) : (
        <div
          className="text-xs text-base-content/50 py-2 space-y-1"
          data-testid="siteprofiler-competitors-not-executed"
        >
          <p>
            Organic competitor identification{" "}
            {supplement
              ? `was ${supplement.state}`
              : "was not run for this snapshot"}
            .
          </p>
          {supplement?.reason ? (
            <p className="text-[11px] break-words">
              Provider said: {supplement.reason}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function MangoolsSiteProfilerSection({
  projectId,
  domain,
}: {
  projectId: string;
  domain: string;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["mangoolsSiteProfilerStatus", projectId, domain];

  const statusQuery = useQuery({
    queryKey,
    queryFn: () =>
      checkMangoolsSiteProfilerStatus({
        data: { projectId, domain },
      }),
    enabled: Boolean(domain),
  });

  const [userConfirmed, setUserConfirmed] = useState(false);
  const [data, setData] = useState<SiteProfilerOverviewResult | null>(null);

  useEffect(() => {
    setData(statusQuery.data?.cachedResult ?? null);
    setUserConfirmed(false);
  }, [statusQuery.data?.cachedResult, domain]);

  const fetchMutation = useMutation({
    mutationFn: async () =>
      fetchMangoolsSiteProfilerOverview({
        data: {
          projectId,
          domain,
          confirmedByUser: true,
          confirmationToken: statusQuery.data?.confirmationToken ?? undefined,
        },
      }),
    onSuccess: (res) => {
      setData(res);
      toast.success("Retrieved domain overview from Mangools SiteProfiler");
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) =>
      toast.error(
        getStandardErrorMessage(err, "Failed to fetch SiteProfiler overview"),
      ),
  });

  const status = statusQuery.data;

  // If feature is disabled or not configured, preserve existing domain overview without intrusive UI
  if (status?.reason === "NOT_CONFIGURED" || status?.reason === "DISABLED") {
    return null;
  }

  return (
    <div
      dir="auto"
      className="rounded-box border border-base-300 bg-base-100 p-4 sm:p-5 space-y-5 shadow-xs min-w-0"
      data-testid="mangools-siteprofiler-section"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b border-base-200 pb-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-bold text-base flex items-center gap-2">
              <Globe className="size-4 text-primary" />
              Mangools SiteProfiler Domain Intelligence
            </h3>
            <span className="badge badge-primary badge-outline badge-xs text-[10px]">
              SiteProfiler
            </span>
            {data?.fromCache && (
              <span className="badge badge-ghost badge-xs text-[10px]">
                Cached
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-base-content/70 break-all">
            Domain authority metrics, backlink summary, top content, and organic
            competitors for <bdi>{domain}</bdi>.
          </p>
        </div>

        <div className="text-[11px] text-base-content/60 flex items-center gap-1.5 shrink-0">
          <Info className="size-3.5 text-info shrink-0" />
          <span>Scores are vendor estimates (distinct from Moz/GSC).</span>
        </div>
      </div>

      {/* Pre-flight / Confirmation */}
      {!data && (
        <div className="rounded-xl border border-base-200 bg-base-200/40 p-4 space-y-3">
          {status?.reason === "QUOTA_EXHAUSTED" && (
            <div className="alert alert-error text-xs">
              <AlertCircle className="size-4 shrink-0" />
              <span>
                Mangools site lookups quota is exhausted (0 remaining).
              </span>
            </div>
          )}

          {status?.canFetch && (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-base-content/70 flex items-center gap-1.5">
                  <Coins className="size-4 text-warning" />
                  Estimated Cost:
                </span>
                <span className="font-bold">1 Site Lookup Credit</span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-base-content/70">Available Quota:</span>
                <span className="font-semibold text-success tabular-nums">
                  {status.remainingQuota ?? "?"} site lookups remaining
                </span>
              </div>

              <div className="pt-2 border-t border-base-300">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-primary checkbox-xs mt-0.5"
                    checked={userConfirmed}
                    onChange={(e) => setUserConfirmed(e.target.checked)}
                    disabled={fetchMutation.isPending}
                  />
                  <span>
                    I confirm spending <strong>1 site lookup</strong> to analyze{" "}
                    <strong>
                      <bdi>{domain}</bdi>
                    </strong>{" "}
                    via Mangools SiteProfiler.
                  </span>
                </label>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  className="btn btn-primary btn-sm gap-1.5"
                  onClick={() => fetchMutation.mutate()}
                  disabled={!userConfirmed || fetchMutation.isPending}
                >
                  {fetchMutation.isPending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Sparkles className="size-4" />
                  )}
                  Analyze with SiteProfiler
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Results View */}
      {data && (
        <div className="space-y-4 min-w-0">
          <SiteProfilerMetricsGrid data={data} />

          {/* Top Content & Competitors */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 min-w-0">
            <SiteProfilerTopContentPanel data={data} />
            <SiteProfilerCompetitorsPanel data={data} />
          </div>

          {/* Footer freshness & refresh */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-base-content/60 pt-2 border-t border-base-200">
            <span className="flex items-center gap-1.5">
              <Clock className="size-3.5" />
              Observed:{" "}
              {Number.isNaN(Date.parse(data.fetchedAt))
                ? data.fetchedAt
                : new Date(data.fetchedAt).toLocaleString()}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-xs gap-1"
              onClick={() => fetchMutation.mutate()}
              disabled={fetchMutation.isPending}
            >
              <RefreshCw className="size-3" />
              Refresh
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
