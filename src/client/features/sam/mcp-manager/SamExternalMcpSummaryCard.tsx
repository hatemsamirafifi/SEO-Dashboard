import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Plug, ShieldCheck, ShieldOff } from "lucide-react";
import {
  getExternalMcpStatusAndConnectionsFn,
  listScopeWordPressProposalsFn,
} from "@/serverFunctions/samCapabilities";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import { deriveExternalMcpHealthState } from "@/shared/samExternalMcpImportExport";

export function SamExternalMcpSummaryCard({
  scope,
}: {
  scope: ExternalMcpScopeInput;
}) {
  const scopeKey = externalMcpScopeQueryKey(scope);
  const statusQuery = useQuery({
    queryKey: scopeKey,
    queryFn: () => getExternalMcpStatusAndConnectionsFn({ data: scope }),
  });
  const proposalsQuery = useQuery({
    queryKey: [...scopeKey, "scope-proposals", "pending"],
    queryFn: () =>
      listScopeWordPressProposalsFn({
        data: { scope, status: "pending", limit: 50 },
      }),
  });

  const payload = statusQuery.data?.ok ? statusQuery.data : null;
  const connections = payload?.connections ?? [];
  const egressEnabled = payload?.egressPolicy.enabled ?? false;
  const egressMode = payload?.egressPolicy.mode ?? "disabled";
  const pendingCount = proposalsQuery.data?.ok
    ? proposalsQuery.data.proposals.length
    : 0;
  const connectedCount = connections.filter(
    (c) => deriveExternalMcpHealthState(c, egressEnabled) === "connected",
  ).length;
  const wpCount = connections.filter((c) => c.kind === "wordpress").length;

  return (
    <section
      aria-label="Universal MCP Manager summary"
      className="space-y-3 rounded-lg border border-base-300 bg-base-200/40 p-4 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Plug className="size-4 text-primary" />
          <h3 className="text-sm font-semibold">
            External MCP &amp; WordPress (
            {scope.kind === "project" ? "Project-scoped" : "Standalone SAM"})
          </h3>
        </div>
        <span
          className={`badge badge-xs gap-1 ${
            egressEnabled ? "badge-success" : "badge-warning"
          }`}
        >
          {egressEnabled ? (
            <ShieldCheck className="size-3" />
          ) : (
            <ShieldOff className="size-3" />
          )}
          {egressEnabled ? `Gateway: ${egressMode}` : "Gateway disabled"}
        </span>
      </div>

      <p className="text-base-content/70">
        Manage MCP servers, WordPress Companion sites, discovered tools,
        execution policies, approvals, and activity in the dedicated Universal
        MCP Management Center.
      </p>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded border border-base-300 bg-base-100 p-2.5">
          <div className="text-[11px] text-base-content/60">Connections</div>
          <div className="text-base font-semibold">
            {statusQuery.isLoading ? "…" : connections.length}
          </div>
        </div>
        <div className="rounded border border-base-300 bg-base-100 p-2.5">
          <div className="text-[11px] text-base-content/60">Connected</div>
          <div className="text-base font-semibold">
            {statusQuery.isLoading ? "…" : connectedCount}
          </div>
        </div>
        <div className="rounded border border-base-300 bg-base-100 p-2.5">
          <div className="text-[11px] text-base-content/60">WordPress</div>
          <div className="text-base font-semibold">
            {statusQuery.isLoading ? "…" : wpCount}
          </div>
        </div>
        <div className="rounded border border-base-300 bg-base-100 p-2.5">
          <div className="text-[11px] text-base-content/60">
            Pending approvals
          </div>
          <div className="text-base font-semibold">
            {proposalsQuery.isLoading ? "…" : pendingCount}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {scope.kind === "project" ? (
          <Link
            to="/p/$projectId/sam/mcp"
            params={{ projectId: scope.projectId }}
            search={{}}
            className="btn btn-primary btn-xs gap-1"
          >
            Open MCP Manager
            <ArrowRight className="size-3" />
          </Link>
        ) : (
          <Link
            to="/sam/mcp"
            search={{ scope: "standalone" }}
            className="btn btn-primary btn-xs gap-1"
          >
            Open MCP Manager
            <ArrowRight className="size-3" />
          </Link>
        )}
        {pendingCount > 0 ? (
          scope.kind === "project" ? (
            <Link
              to="/p/$projectId/sam/mcp"
              params={{ projectId: scope.projectId }}
              search={{ section: "approvals" }}
              className="btn btn-outline btn-warning btn-xs"
            >
              Review {pendingCount} pending
            </Link>
          ) : (
            <Link
              to="/sam/mcp"
              search={{ scope: "standalone", section: "approvals" }}
              className="btn btn-outline btn-warning btn-xs"
            >
              Review {pendingCount} pending
            </Link>
          )
        ) : null}
      </div>
    </section>
  );
}
