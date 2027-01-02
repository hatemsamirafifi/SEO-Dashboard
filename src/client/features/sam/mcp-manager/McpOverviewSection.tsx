import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Plug,
  Server,
  ShieldAlert,
} from "lucide-react";
import type { ExternalMcpPublicConnection } from "@/shared/samExternalMcp";
import {
  deriveExternalMcpHealthState,
  type ExternalMcpDerivedState,
} from "@/shared/samExternalMcpImportExport";
import type { McpManagerSection } from "./SamMcpManagerPage";

const stateBadge: Record<ExternalMcpDerivedState, string> = {
  connected: "badge-success",
  configured: "badge-ghost",
  disabled: "badge-ghost",
  degraded: "badge-warning",
  unauthorized: "badge-error",
  unreachable: "badge-error",
  disconnected: "badge-outline",
};

export function McpOverviewSection({
  connections,
  egressEnabled,
  egressMode,
  toolCount,
  grantedToolCount,
  pendingApprovalCount,
  onNavigateSection,
  onInspectServer,
  isLoading,
}: {
  connections: readonly ExternalMcpPublicConnection[];
  egressEnabled: boolean;
  egressMode: string;
  toolCount: number;
  grantedToolCount: number;
  pendingApprovalCount: number;
  onNavigateSection: (section: McpManagerSection) => void;
  onInspectServer: (connectionId: string) => void;
  isLoading: boolean;
}) {
  const states = connections.map((c) =>
    deriveExternalMcpHealthState(c, egressEnabled),
  );
  const connected = states.filter((s) => s === "connected").length;
  const degradedOrDown = states.filter(
    (s) => s === "degraded" || s === "unauthorized" || s === "unreachable",
  ).length;
  const wpCount = connections.filter((c) => c.kind === "wordpress").length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label="Total servers"
          value={isLoading ? "…" : String(connections.length)}
          sub={`${wpCount} WordPress · ${connections.length - wpCount} generic`}
          icon={<Server className="size-4 text-primary" />}
        />
        <KpiCard
          label="Connected"
          value={isLoading ? "…" : String(connected)}
          sub={
            degradedOrDown > 0
              ? `${degradedOrDown} degraded / unreachable`
              : "No active errors"
          }
          icon={
            degradedOrDown > 0 ? (
              <AlertTriangle className="size-4 text-warning" />
            ) : (
              <CheckCircle2 className="size-4 text-success" />
            )
          }
        />
        <KpiCard
          label="Discovered tools"
          value={isLoading ? "…" : String(toolCount)}
          sub={`${grantedToolCount} explicitly granted`}
          icon={<Plug className="size-4 text-primary" />}
        />
        <KpiCard
          label="Pending approvals"
          value={isLoading ? "…" : String(pendingApprovalCount)}
          sub={`Egress mode: ${egressMode}`}
          icon={<ShieldAlert className="size-4 text-warning" />}
        />
      </div>

      {pendingApprovalCount > 0 ? (
        <div
          role="alert"
          className="alert alert-warning flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
        >
          <span>
            <strong>{pendingApprovalCount}</strong> draft-write proposal(s)
            awaiting explicit human review and approval.
          </span>
          <button
            type="button"
            className="btn btn-xs btn-outline gap-1"
            onClick={() => onNavigateSection("approvals")}
          >
            Open Approval Center
            <ArrowRight className="size-3" />
          </button>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-primary btn-xs"
          onClick={() => onNavigateSection("servers")}
        >
          Manage servers
        </button>
        <button
          type="button"
          className="btn btn-outline btn-xs"
          onClick={() => onNavigateSection("tools")}
        >
          Review tool grants
        </button>
        <button
          type="button"
          className="btn btn-outline btn-xs"
          onClick={() => onNavigateSection("settings")}
        >
          Import / Export JSON
        </button>
        <button
          type="button"
          className="btn btn-outline btn-xs"
          onClick={() => onNavigateSection("security")}
        >
          Security posture
        </button>
      </div>

      <div className="rounded-lg border border-base-300 bg-base-100">
        <div className="border-b border-base-300 px-3 py-2 text-xs font-semibold">
          Connected &amp; Staged Servers
        </div>
        {isLoading ? (
          <div className="p-4 text-xs text-base-content/60">
            Loading MCP servers…
          </div>
        ) : connections.length === 0 ? (
          <div className="space-y-2 p-6 text-center text-xs text-base-content/60">
            <p>No MCP servers configured in this scope yet.</p>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              onClick={() => onNavigateSection("servers")}
            >
              Add MCP Server
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="table table-xs">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  <th>State</th>
                  <th>Policy</th>
                  <th>Last Sync</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {connections.map((conn) => {
                  const state = deriveExternalMcpHealthState(
                    conn,
                    egressEnabled,
                  );
                  return (
                    <tr key={conn.id}>
                      <td className="font-medium" dir="auto">
                        {conn.name}
                      </td>
                      <td>
                        <span className="badge badge-xs badge-outline">
                          {conn.kind === "wordpress" ? "WordPress" : "Generic"}
                        </span>
                      </td>
                      <td>
                        <span className={`badge badge-xs ${stateBadge[state]}`}>
                          {state}
                        </span>
                      </td>
                      <td>
                        <span className="font-mono text-[11px]">
                          {conn.executionMode}
                        </span>
                      </td>
                      <td dir="ltr" className="text-base-content/60">
                        {conn.lastSuccessAt
                          ? conn.lastSuccessAt.slice(0, 19).replace("T", " ")
                          : "Never"}
                      </td>
                      <td className="text-end">
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => onInspectServer(conn.id)}
                        >
                          Manage
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  icon,
}: {
  label: string;
  value: string;
  sub: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-base-300 bg-base-100 p-3">
      <div className="flex items-center justify-between gap-2 text-xs text-base-content/60">
        <span>{label}</span>
        {icon}
      </div>
      <div className="mt-1 text-xl font-semibold">{value}</div>
      <div className="mt-0.5 text-[11px] text-base-content/60">{sub}</div>
    </div>
  );
}
