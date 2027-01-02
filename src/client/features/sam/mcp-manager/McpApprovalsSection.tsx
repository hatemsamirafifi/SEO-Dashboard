import { useQuery } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import { listScopeWordPressProposalsFn } from "@/serverFunctions/samCapabilities";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpPublicConnection,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import { isWordPressWriteEndpoint } from "@/shared/samWordPressEndpoint";
import { SamWordPressApprovalQueue } from "../skills/SamWordPressApprovalQueue";

const STATUS_FILTERS = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "approved", label: "Approved" },
  { key: "consumed", label: "Executed" },
  { key: "stale", label: "Stale" },
  { key: "rejected", label: "Rejected" },
  { key: "expired", label: "Expired" },
  { key: "proposal_only", label: "Proposal only" },
] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number]["key"];

export function McpApprovalsSection({
  scope,
  connections,
  egressEnabled,
}: {
  scope: ExternalMcpScopeInput;
  connections: readonly ExternalMcpPublicConnection[];
  egressEnabled: boolean;
}) {
  const scopeKey = externalMcpScopeQueryKey(scope);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const writeConnections = connections.filter(
    (c) => c.kind === "wordpress" && isWordPressWriteEndpoint(c.endpointUrl),
  );
  const [selectedConnId, setSelectedConnId] = useState<string>(
    writeConnections[0]?.id ?? "",
  );
  const activeConn =
    writeConnections.find((c) => c.id === selectedConnId) ??
    writeConnections[0];

  const summaryQuery = useQuery({
    queryKey: [...scopeKey, "scope-proposals", statusFilter],
    queryFn: () =>
      listScopeWordPressProposalsFn({
        data: { scope, status: statusFilter, limit: 100 },
      }),
  });

  const proposals = summaryQuery.data?.ok ? summaryQuery.data.proposals : [];

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        {STATUS_FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`btn btn-xs ${
              statusFilter === f.key ? "btn-primary" : "btn-ghost"
            }`}
            onClick={() => setStatusFilter(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>

      <section className="rounded-lg border border-base-300 bg-base-100">
        <div className="border-b border-base-300 px-3 py-2 font-semibold">
          Scope-wide Approval Summary ({proposals.length})
        </div>
        {summaryQuery.isLoading ? (
          <p className="p-3 text-base-content/60">Loading approvals…</p>
        ) : proposals.length === 0 ? (
          <p className="p-3 text-base-content/60">
            No approvals match status filter &quot;{statusFilter}&quot;.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="table table-xs">
              <thead>
                <tr>
                  <th>Summary</th>
                  <th>Site</th>
                  <th>Status</th>
                  <th>Execution</th>
                  <th>Risk</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {proposals.map((p) => (
                  <tr key={p.id}>
                    <td dir="auto" className="max-w-xs truncate font-medium">
                      {p.diff.summary}
                    </td>
                    <td>{p.connectionName}</td>
                    <td>
                      <span className="badge badge-xs badge-outline">
                        {p.status}
                      </span>
                    </td>
                    <td className="font-mono text-[11px]">
                      {p.executionState}
                    </td>
                    <td>
                      {p.riskLevel === "high" ? (
                        <span className="badge badge-xs badge-error">high</span>
                      ) : (
                        <span className="badge badge-xs badge-ghost">
                          {p.riskLevel}
                        </span>
                      )}
                    </td>
                    <td dir="ltr" className="text-base-content/60">
                      {p.updatedAt.slice(0, 19).replace("T", " ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {writeConnections.length === 0 ? (
        <div className="alert alert-info py-2 text-xs">
          <ShieldAlert className="size-4 shrink-0" />
          <span>
            No WordPress draft-write connections (
            <code>/openseo-mcp/v1/write</code>) are configured in this scope
            yet. Add one in Servers to create and review draft proposals.
          </span>
        </div>
      ) : (
        <section className="space-y-2 rounded-lg border border-base-300 bg-base-100 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              Review Queue &amp; Diff Inspector
            </span>
            <select
              aria-label="Select WordPress site for approval queue"
              className="select select-xs select-bordered"
              value={activeConn?.id ?? ""}
              onChange={(e) => setSelectedConnId(e.target.value)}
            >
              {writeConnections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          {activeConn ? (
            <SamWordPressApprovalQueue
              scope={scope}
              connection={activeConn}
              canExecute={
                egressEnabled &&
                activeConn.status === "active" &&
                activeConn.executionMode === "approval_required"
              }
            />
          ) : null}
        </section>
      )}
    </div>
  );
}
