import { Globe, Loader2 } from "lucide-react";
import type { OpenPageRankBulkEnrichmentResult } from "@/serverFunctions/openPageRank";
import type { OpenPageRankDomainMetric } from "@/server/lib/openpagerank/types";

export function estimateOprSerpQuota(urls: readonly string[]): {
  uniqueHosts: number;
  estimatedQuota: number;
} {
  const registered = new Set<string>();
  const hosts = new Set<string>();
  for (const raw of urls) {
    try {
      const hostname = new URL(raw).hostname
        .toLowerCase()
        .replace(/^www\./u, "");
      if (!hostname.includes(".")) continue;
      hosts.add(hostname);
      const parts = hostname.split(".");
      const last2 = parts.slice(-2).join(".");
      registered.add(
        [
          "com.eg",
          "net.eg",
          "com.sa",
          "co.uk",
          "com.au",
          "co.ae",
          "com.ae",
        ].includes(last2) && parts.length >= 3
          ? parts.slice(-3).join(".")
          : last2,
      );
    } catch {
      // Ignore malformed URLs in UI estimate
    }
  }
  return { uniqueHosts: hosts.size, estimatedQuota: registered.size };
}

export function OpenPageRankSerpBanner({
  urlCount,
  estimatedQuota,
  loading,
  error,
  result,
  disabled,
  onFetch,
}: {
  urlCount: number;
  estimatedQuota: number;
  loading: boolean;
  error: string | null;
  result: OpenPageRankBulkEnrichmentResult | null;
  disabled: boolean;
  onFetch: () => void;
}) {
  return (
    <div
      className="rounded-lg border border-base-300 bg-base-200/40 p-2.5 mb-3 space-y-1.5 text-xs"
      data-testid="opr-serp-banner"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-base-content/80">
          <Globe className="size-3.5 text-primary shrink-0" />
          <span className="font-medium">Open Page Rank Domain Authority</span>
          <span
            className="badge badge-outline badge-xs font-mono"
            data-testid="opr-serp-cost-estimate"
          >
            Est. {estimatedQuota} domain(s) ({urlCount} URLs)
          </span>
          {result ? (
            <span
              className="badge badge-ghost badge-xs font-mono"
              data-testid="opr-serp-release"
            >
              as_of {result.asOf || "n/a"} · {result.latencyMs}ms
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="btn btn-xs btn-outline gap-1"
          disabled={disabled || loading || urlCount === 0}
          onClick={onFetch}
          data-testid="opr-fetch-serp-btn"
        >
          {loading ? <Loader2 className="size-3 animate-spin" /> : null}
          Fetch Domain Authority
        </button>
      </div>
      <p className="text-[11px] text-base-content/60">
        Domain/host-level Common Crawl authority (0–10). Distinct from
        page-level strength and Mangools/SE Ranking metrics; weighted Ref.
        Domains is not a raw backlink count.
      </p>
      {error ? (
        <div
          className="text-[11px] text-error"
          role="alert"
          data-testid="opr-serp-error"
        >
          {error}
        </div>
      ) : null}
    </div>
  );
}

export function OpenPageRankSerpRowBadge({
  metric,
}: {
  metric: OpenPageRankDomainMetric;
}) {
  const weightedRef = metric.subdomainMetric
    ? metric.subdomainMetric.authorityWeightedReferringHosts
    : metric.authorityWeightedReferringDomains;

  return (
    <div
      className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-base-content/75 font-mono"
      data-testid="opr-serp-row-metrics"
      dir="auto"
    >
      <span className="badge badge-ghost badge-xs">
        {metric.authorityScope === "subdomain_host"
          ? "host scope"
          : "domain scope"}
      </span>
      {!metric.found ? (
        <span className="text-warning" data-testid="opr-serp-missing-status">
          OPR: not found ({metric.status})
        </span>
      ) : (
        <>
          <span>
            OPR {metric.openPageRank !== null ? metric.openPageRank : "—"}
          </span>
          <span>
            Rank{" "}
            {metric.globalRank !== null
              ? `#${metric.globalRank.toLocaleString()}`
              : "—"}
          </span>
          <span title="Authority-weighted referring domains/hosts (not literal backlink count)">
            Weighted Ref.{" "}
            {weightedRef !== null ? weightedRef.toLocaleString() : "—"}
          </span>
        </>
      )}
      {metric.asOf ? (
        <span className="text-base-content/50">as_of {metric.asOf}</span>
      ) : null}
    </div>
  );
}
