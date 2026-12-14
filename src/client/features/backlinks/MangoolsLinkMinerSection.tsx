/* eslint-disable eslint/complexity, eslint/max-lines-per-function */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Clock,
  Coins,
  ExternalLink,
  Link as LinkIcon,
  Loader2,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import {
  checkMangoolsBacklinksStatus,
  fetchMangoolsBacklinks,
} from "@/serverFunctions/backlinks";
import type { LinkMinerOverviewResult } from "@/server/lib/mangools/types";
import { getStandardErrorMessage } from "@/client/lib/error-messages";

export function MangoolsLinkMinerSection({
  projectId,
  target,
  scope = "domain",
}: {
  projectId: string;
  target: string;
  scope?: "domain" | "url";
}) {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<
    "all" | "dofollow" | "nofollow" | "new" | "lost"
  >("all");
  const queryKey = [
    "mangoolsLinkMinerStatus",
    projectId,
    target,
    scope,
    filter,
  ];

  const statusQuery = useQuery({
    queryKey,
    queryFn: () =>
      checkMangoolsBacklinksStatus({
        data: { projectId, target, scope, filter },
      }),
    enabled: Boolean(projectId && target),
  });

  const [userConfirmed, setUserConfirmed] = useState(false);
  const [data, setData] = useState<LinkMinerOverviewResult | null>(null);

  useEffect(() => {
    setData(statusQuery.data?.cachedResult ?? null);
    setUserConfirmed(false);
  }, [statusQuery.data?.cachedResult, target, scope, filter]);

  const fetchMutation = useMutation({
    mutationFn: async () =>
      fetchMangoolsBacklinks({
        data: {
          projectId,
          target,
          scope,
          limit: statusQuery.data?.displayRowsLimit,
          filter,
          confirmedByUser: true,
          confirmationToken: statusQuery.data?.confirmationToken ?? undefined,
        },
      }),
    onSuccess: (res) => {
      setData(res);
      toast.success(
        `Retrieved ${res.links.length} backlinks from Mangools LinkMiner`,
      );
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) =>
      toast.error(
        getStandardErrorMessage(err, "Failed to fetch LinkMiner backlinks"),
      ),
  });

  const status = statusQuery.data;

  return (
    <div
      dir="auto"
      className="rounded-box border border-base-300 bg-base-100 p-5 space-y-5 shadow-xs"
      data-testid="mangools-linkminer-section"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b border-base-200 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="font-bold text-base flex items-center gap-2">
              <LinkIcon className="size-4 text-primary" />
              Mangools LinkMiner Backlinks
            </h3>
            <span className="badge badge-primary badge-outline badge-xs text-[10px]">
              LinkMiner
            </span>
            {data?.fromCache && (
              <span className="badge badge-ghost badge-xs text-[10px]">
                Cached
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-base-content/70">
            On-demand backlink profile, referring domains, quality metrics and
            anchor texts.
          </p>
        </div>

        {/* Filters */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {(["all", "dofollow", "nofollow", "new", "lost"] as const).map(
            (f) => (
              <button
                key={f}
                type="button"
                className={`btn btn-xs ${
                  filter === f ? "btn-primary" : "btn-ghost"
                }`}
                onClick={() => setFilter(f)}
              >
                {f}
              </button>
            ),
          )}
        </div>
      </div>

      {/* Pre-flight / Status Panel */}
      {!data && (
        <div className="rounded-xl border border-base-200 bg-base-200/40 p-4 space-y-3">
          {status?.reason === "NOT_CONFIGURED" && (
            <div className="alert alert-warning text-xs">
              <AlertCircle className="size-4 shrink-0" />
              <span>
                Mangools API key is not configured. Please add your API key in
                Organization Settings.
              </span>
            </div>
          )}

          {status?.reason === "DISABLED" && (
            <div className="alert alert-warning text-xs">
              <AlertCircle className="size-4 shrink-0" />
              <span>
                LinkMiner Backlinks is currently disabled in Mangools settings.
              </span>
            </div>
          )}

          {status?.reason === "QUOTA_EXHAUSTED" && (
            <div className="alert alert-error text-xs">
              <AlertCircle className="size-4 shrink-0" />
              <span>
                Mangools backlink rows quota is exhausted (0 rows remaining).
              </span>
            </div>
          )}

          {status?.canFetch && (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-base-content/70 flex items-center gap-1.5">
                  <Coins className="size-4 text-warning" />
                  Estimated Impact:
                </span>
                <span className="font-bold">
                  {status.cost} Backlink Rows (quota consumption)
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-base-content/70">Available Quota:</span>
                <span className="font-semibold text-success tabular-nums">
                  {status.remainingQuota ?? "?"} rows remaining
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
                    I confirm spending up to <strong>{status.cost} rows</strong>{" "}
                    from the Mangools Backlinks quota pool for this target.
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
                  Fetch Backlinks
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Results View */}
      {data && (
        <div className="space-y-4">
          {/* Summary Cards */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 text-center">
            <div className="rounded-lg bg-base-200/60 p-3">
              <span className="block text-[11px] text-base-content/60">
                Total Backlinks
              </span>
              <span className="text-lg font-bold text-primary">
                {data.totalBacklinks.toLocaleString()}
              </span>
            </div>

            <div className="rounded-lg bg-base-200/60 p-3">
              <span className="block text-[11px] text-base-content/60">
                Referring Domains
              </span>
              <span className="text-lg font-bold text-secondary">
                {data.referringDomains !== null
                  ? data.referringDomains.toLocaleString()
                  : data.siteProfilerFallback?.referringDomains != null
                    ? data.siteProfilerFallback.referringDomains.toLocaleString()
                    : "Unavailable"}
              </span>
              {data.referringDomains === null &&
                data.siteProfilerFallback?.referringDomains != null && (
                  <span className="block text-[10px] text-base-content/60">
                    Cached SiteProfiler ·{" "}
                    {new Date(
                      data.siteProfilerFallback.fetchedAt,
                    ).toLocaleDateString()}
                  </span>
                )}
              {data.returnedPageDistinctDomains != null && (
                <span className="block text-[10px] text-base-content/50">
                  Page distinct: {data.returnedPageDistinctDomains}
                </span>
              )}
            </div>

            <div className="rounded-lg bg-base-200/60 p-3">
              <span className="block text-[11px] text-base-content/60">
                Referring IPs
              </span>
              <span className="text-lg font-bold">
                {data.referringIps !== null
                  ? data.referringIps.toLocaleString()
                  : data.siteProfilerFallback?.referringIps != null
                    ? data.siteProfilerFallback.referringIps.toLocaleString()
                    : "Unavailable"}
              </span>
              {data.referringIps === null &&
                data.siteProfilerFallback?.referringIps != null && (
                  <span className="block text-[10px] text-base-content/60">
                    Cached SiteProfiler ·{" "}
                    {new Date(
                      data.siteProfilerFallback.fetchedAt,
                    ).toLocaleDateString()}
                  </span>
                )}
            </div>

            <div className="rounded-lg bg-base-200/60 p-3">
              <span className="block text-[11px] text-base-content/60">
                Citation Flow (CF)
              </span>
              <span className="text-lg font-bold text-accent">
                {data.citationFlow ?? "—"}
              </span>
            </div>

            <div className="rounded-lg bg-base-200/60 p-3">
              <span className="block text-[11px] text-base-content/60">
                Trust Flow (TF)
              </span>
              <span className="text-lg font-bold text-success">
                {data.trustFlow ?? "—"}
              </span>
            </div>
          </div>

          {/* Links Table */}
          <div className="overflow-x-auto rounded-lg border border-base-200">
            <table className="table table-xs w-full">
              <thead>
                <tr className="bg-base-200/60 text-base-content/70">
                  <th>Source URL / Target</th>
                  <th>Anchor Text</th>
                  <th className="text-center">Type</th>
                  <th className="text-center">DA</th>
                  <th className="text-center">CF</th>
                  <th className="text-center">TF</th>
                  <th>Dates</th>
                </tr>
              </thead>
              <tbody>
                {data.links.map((link, idx) => (
                  <tr key={idx} className="hover:bg-base-200/30">
                    <td className="max-w-xs">
                      <div className="font-medium truncate text-xs">
                        <a
                          href={link.urlFrom}
                          target="_blank"
                          rel="noreferrer"
                          className="hover:underline flex items-center gap-1 text-primary"
                        >
                          <span className="truncate">{link.urlFrom}</span>
                          <ExternalLink className="size-3 shrink-0" />
                        </a>
                      </div>
                      <div className="text-[11px] text-base-content/50 truncate">
                        → {link.urlTo}
                      </div>
                    </td>
                    <td className="max-w-[200px] text-xs">
                      <span className="truncate block font-mono text-[11px]">
                        {link.anchor || "(empty anchor)"}
                      </span>
                    </td>
                    <td className="text-center">
                      <span
                        className={`badge badge-xs text-[10px] ${
                          link.nofollow ? "badge-ghost" : "badge-success"
                        }`}
                      >
                        {link.nofollow ? "Nofollow" : "Dofollow"}
                      </span>
                      {link.isNew && (
                        <span className="badge badge-xs badge-info text-[9px] ml-1">
                          New
                        </span>
                      )}
                      {link.isLost && (
                        <span className="badge badge-xs badge-error text-[9px] ml-1">
                          Lost
                        </span>
                      )}
                    </td>
                    <td className="text-center font-mono text-xs">
                      {link.da ?? "—"}
                    </td>
                    <td className="text-center font-mono text-xs">
                      {link.cf ?? "—"}
                    </td>
                    <td className="text-center font-mono text-xs">
                      {link.tf ?? "—"}
                    </td>
                    <td className="text-[11px] text-base-content/60 whitespace-nowrap">
                      {link.lastSeen
                        ? new Date(link.lastSeen).toLocaleDateString()
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-xs text-base-content/60 pt-2 border-t border-base-200">
            <span className="flex items-center gap-1.5">
              <Clock className="size-3.5" />
              Fetched: {new Date(data.fetchedAt).toLocaleString()}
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
