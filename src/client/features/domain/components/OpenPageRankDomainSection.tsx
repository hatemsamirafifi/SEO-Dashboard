import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AlertCircle, Globe, Loader2, RefreshCw } from "lucide-react";
import { fetchDomainOpenPageRankFn } from "@/serverFunctions/openPageRank";
import type { OpenPageRankBulkEnrichmentResult } from "@/server/features/openpagerank/OpenPageRankService";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import { estimateOprSerpQuota } from "@/client/features/keywords/components/OpenPageRankSerpPanel";

type ChartPoint = {
  date: string;
  measured: number | null;
  estimated: number | null;
};

function buildHistorySeries(
  points: Array<{ date: string; openPageRank: number; estimated: boolean }>,
): ChartPoint[] {
  return points.slice(-36).map((p) => ({
    date: p.date.slice(0, 7),
    measured: p.estimated ? null : p.openPageRank,
    estimated: p.estimated ? p.openPageRank : null,
  }));
}

export function OpenPageRankDomainSection({
  projectId,
  domain,
}: {
  projectId: string;
  domain: string;
}) {
  const [competitorInput, setCompetitorInput] = useState("");
  const [data, setData] = useState<OpenPageRankBulkEnrichmentResult | null>(
    null,
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const targets = [
    domain,
    ...competitorInput
      .split(/[\s,;\n]+/u)
      .map((v) => v.trim())
      .filter(Boolean),
  ].slice(0, 10);
  const costEst = estimateOprSerpQuota(
    targets.map((t) => (t.includes("://") ? t : `https://${t}`)),
  );

  const mutation = useMutation({
    mutationFn: () =>
      fetchDomainOpenPageRankFn({
        data: { projectId, targets, includeHistory: true },
      }),
    onSuccess: (res) => {
      setData(res);
      setErrorMsg(null);
    },
    onError: (err) => {
      setErrorMsg(getStandardErrorMessage(err));
    },
  });

  const primary = data?.items[0] ?? null;
  const competitors = data ? data.items.slice(1) : [];
  const historySeries = primary
    ? buildHistorySeries(primary.monthlyHistory)
    : [];

  return (
    <div
      className="card bg-base-100 border border-base-300"
      data-testid="opr-domain-section"
    >
      <div className="card-body p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold flex items-center gap-1.5">
              <Globe className="size-4 text-primary" />
              Open Page Rank Authority &amp; Monthly History
            </h3>
            <p className="text-xs text-base-content/60">
              On-demand Common Crawl domain/host authority (request-scoped, no
              persistent mirror DB). Weighted Ref. Domains is not a raw backlink
              count.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="badge badge-outline badge-xs font-mono"
              data-testid="opr-domain-cost-estimate"
            >
              Est. {costEst.estimatedQuota} domain(s)
            </span>
            <button
              type="button"
              className="btn btn-xs btn-primary gap-1"
              disabled={mutation.isPending || !domain.trim()}
              onClick={() => mutation.mutate()}
              data-testid="opr-domain-fetch-btn"
            >
              {mutation.isPending ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <RefreshCw className="size-3" />
              )}
              Fetch Open Page Rank
            </button>
          </div>
        </div>

        <label className="form-control w-full">
          <span className="label-text text-xs mb-1">
            Compare Competitors (optional, comma-separated domains up to 9)
          </span>
          <input
            type="text"
            dir="auto"
            className="input input-xs input-bordered w-full font-mono"
            placeholder="turkan-eg.com, greengrasseg.com, champkit.sa"
            value={competitorInput}
            onChange={(e) => setCompetitorInput(e.currentTarget.value)}
            data-testid="opr-domain-competitors-input"
          />
        </label>

        {errorMsg ? (
          <div className="alert alert-error text-xs p-2" role="alert">
            <AlertCircle className="size-4" />
            <span>{errorMsg}</span>
          </div>
        ) : null}

        {primary ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <div className="rounded-lg bg-base-200/60 p-2.5">
                <span className="block text-[11px] text-base-content/60">
                  Open Page Rank ({primary.authorityScope})
                </span>
                <span
                  className="text-lg font-bold font-mono"
                  data-testid="opr-domain-score"
                >
                  {primary.found && primary.openPageRank !== null
                    ? `${primary.openPageRank}/10`
                    : "Not found"}
                </span>
              </div>
              <div className="rounded-lg bg-base-200/60 p-2.5">
                <span className="block text-[11px] text-base-content/60">
                  Global Rank
                </span>
                <span className="text-lg font-bold font-mono">
                  {primary.globalRank !== null
                    ? `#${primary.globalRank.toLocaleString()}`
                    : "—"}
                </span>
              </div>
              <div className="rounded-lg bg-base-200/60 p-2.5">
                <span className="block text-[11px] text-base-content/60">
                  Weighted Ref. Domains
                </span>
                <span className="text-lg font-bold font-mono">
                  {primary.authorityWeightedReferringDomains !== null
                    ? primary.authorityWeightedReferringDomains.toLocaleString()
                    : "—"}
                </span>
              </div>
              <div className="rounded-lg bg-base-200/60 p-2.5">
                <span className="block text-[11px] text-base-content/60">
                  Release (as_of)
                </span>
                <span className="text-sm font-semibold font-mono">
                  {primary.asOf || "—"}
                </span>
                <span className="block text-[10px] text-base-content/50">
                  {primary.measuredHistoryCount} measured ·{" "}
                  {primary.estimatedHistoryCount} est.
                </span>
              </div>
            </div>

            {historySeries.length > 0 ? (
              <div
                className="rounded-lg border border-base-200 p-3 space-y-1.5"
                data-testid="opr-history-chart"
              >
                <div className="flex flex-wrap items-center justify-between text-xs">
                  <span className="font-medium">
                    Monthly OPR History (
                    <bdi>{primary.normalizedHost ?? domain}</bdi>)
                  </span>
                  <span className="text-[11px] text-base-content/60">
                    Measured points (solid) vs linearly interpolated estimates
                    (dashed)
                  </span>
                </div>
                <div className="h-52 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={historySeries}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                      <XAxis dataKey="date" tick={{ fontSize: 10 }} />
                      <YAxis domain={[0, 10]} tick={{ fontSize: 10 }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Line
                        type="monotone"
                        dataKey="measured"
                        name="Measured (Common Crawl)"
                        stroke="#2563eb"
                        strokeWidth={2}
                        connectNulls={false}
                        dot={{ r: 3 }}
                        isAnimationActive={false}
                      />
                      <Line
                        type="monotone"
                        dataKey="estimated"
                        name="Interpolated Estimate"
                        stroke="#f59e0b"
                        strokeWidth={2}
                        strokeDasharray="4 3"
                        connectNulls={false}
                        dot={{ r: 3 }}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            ) : null}

            {competitors.length > 0 ? (
              <div className="overflow-x-auto rounded-lg border border-base-200">
                <table
                  className="table table-xs w-full"
                  data-testid="opr-competitor-table"
                >
                  <thead>
                    <tr className="text-[11px] text-base-content/60">
                      <th>Target</th>
                      <th>Scope</th>
                      <th>Status</th>
                      <th>OPR (0–10)</th>
                      <th>Global Rank</th>
                      <th>Weighted Ref.</th>
                      <th>History (M / E)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[primary, ...competitors].map((row) => (
                      <tr key={row.requestedInput}>
                        <td className="font-mono text-xs" dir="auto">
                          <bdi>{row.normalizedHost ?? row.requestedInput}</bdi>
                        </td>
                        <td className="text-[11px]">{row.authorityScope}</td>
                        <td className="text-[11px]">
                          {row.found ? (
                            "found"
                          ) : (
                            <span className="text-warning">missing</span>
                          )}
                        </td>
                        <td className="font-mono">{row.openPageRank ?? "—"}</td>
                        <td className="font-mono">
                          {row.globalRank !== null
                            ? row.globalRank.toLocaleString()
                            : "—"}
                        </td>
                        <td className="font-mono">
                          {row.authorityWeightedReferringDomains !== null
                            ? row.authorityWeightedReferringDomains.toLocaleString()
                            : "—"}
                        </td>
                        <td className="font-mono text-[11px]">
                          {row.measuredHistoryCount} /{" "}
                          {row.estimatedHistoryCount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
