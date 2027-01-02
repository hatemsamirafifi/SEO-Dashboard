import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Lock, ShieldCheck, ShieldOff } from "lucide-react";
import { useState } from "react";
import { setExternalMcpExecutionModeFn } from "@/serverFunctions/samCapabilities";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpPublicConnection,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import { isWordPressWriteEndpoint } from "@/shared/samWordPressEndpoint";

export function McpPermissionsSection({
  scope,
  connections,
  egressEnabled,
  egressMode,
}: {
  scope: ExternalMcpScopeInput;
  connections: readonly ExternalMcpPublicConnection[];
  egressEnabled: boolean;
  egressMode: string;
}) {
  const queryClient = useQueryClient();
  const scopeKey = externalMcpScopeQueryKey(scope);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const modeMutation = useMutation({
    mutationFn: (input: {
      connectionId: string;
      executionMode: "analysis_only" | "approval_required";
    }) =>
      setExternalMcpExecutionModeFn({
        data: {
          scope,
          connectionId: input.connectionId,
          executionMode: input.executionMode,
        },
      }),
    onSuccess: (res) => {
      setStatusMessage(
        res.ok
          ? `${res.connection.name}: policy updated to ${res.connection.executionMode}.`
          : `Policy update blocked: ${res.error}`,
      );
      void queryClient.invalidateQueries({ queryKey: scopeKey });
    },
  });

  return (
    <div className="space-y-4 text-xs">
      <section className="space-y-2 rounded-lg border border-base-300 bg-base-100 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Global Runtime Policy</h2>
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
            {egressEnabled ? `Enabled (${egressMode})` : "Disabled by default"}
          </span>
        </div>
        <p className="text-base-content/70">
          Server-side policy cannot be overridden from the UI. Production
          external MCP stays disabled by default (
          <code>SAM_EXTERNAL_MCP_ENABLED=false</code>). All write operations
          require Approval Mode, explicit tool grants, and durable human
          approval.
        </p>
        <div className="grid gap-2 md:grid-cols-3">
          <div className="rounded border border-base-300 bg-base-200/40 p-2.5">
            <div className="font-semibold">Analysis Only</div>
            <p className="mt-1 text-[11px] text-base-content/70">
              Read-only abilities only. Zero draft or metadata mutations.
            </p>
          </div>
          <div className="rounded border border-base-300 bg-base-200/40 p-2.5">
            <div className="font-semibold">Approval Mode</div>
            <p className="mt-1 text-[11px] text-base-content/70">
              Draft-only mutations on verified WordPress{" "}
              <code>/openseo-mcp/v1/write</code> endpoints after explicit human
              approval. No publishing or scheduling.
            </p>
          </div>
          <div className="rounded border border-base-300 bg-base-200/60 p-2.5 opacity-75">
            <div className="flex items-center gap-1 font-semibold">
              <Lock className="size-3" />
              Autonomous Mode (Locked)
            </div>
            <p className="mt-1 text-[11px] text-base-content/70">
              Hard-blocked server-side and unavailable in Phase 3.1.
            </p>
          </div>
        </div>
      </section>

      <section className="space-y-2 rounded-lg border border-base-300 bg-base-100 p-4">
        <h2 className="text-sm font-semibold">Scope Isolation</h2>
        <p className="text-base-content/70">
          Active scope:{" "}
          <strong>
            {scope.kind === "project"
              ? `Project (${scope.projectId})`
              : "Standalone SAM (owner-isolated)"}
          </strong>
          . Credentials, tool catalogs, approvals, and activity records are
          enforced server-side per scope. Organization-wide shared connections
          are intentionally unavailable until explicit multi-user ownership
          grants are approved.
        </p>
      </section>

      {statusMessage ? (
        <div role="status" className="alert alert-info py-2 text-xs">
          <span>{statusMessage}</span>
        </div>
      ) : null}

      <section className="rounded-lg border border-base-300 bg-base-100">
        <div className="border-b border-base-300 px-3 py-2 text-xs font-semibold">
          Per-Server Execution Policy
        </div>
        {connections.length === 0 ? (
          <p className="p-4 text-base-content/60">
            No servers configured in this scope.
          </p>
        ) : (
          <div className="divide-y divide-base-300">
            {connections.map((conn) => {
              const supportsApprovalMode =
                conn.kind === "wordpress" &&
                isWordPressWriteEndpoint(conn.endpointUrl);
              return (
                <div
                  key={conn.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-3"
                >
                  <div>
                    <div className="font-semibold" dir="auto">
                      {conn.name}
                    </div>
                    <div className="text-[11px] text-base-content/60">
                      {conn.kind} ·{" "}
                      {supportsApprovalMode
                        ? "Draft-write channel"
                        : "Read-only channel"}
                    </div>
                  </div>
                  <select
                    aria-label={`Execution policy for ${conn.name}`}
                    className="select select-xs select-bordered"
                    value={conn.executionMode}
                    disabled={
                      conn.status === "disconnected" || modeMutation.isPending
                    }
                    onChange={(event) => {
                      const next =
                        event.target.value === "approval_required"
                          ? "approval_required"
                          : "analysis_only";
                      modeMutation.mutate({
                        connectionId: conn.id,
                        executionMode: next,
                      });
                    }}
                  >
                    <option value="analysis_only">Analysis Only</option>
                    <option
                      value="approval_required"
                      disabled={!supportsApprovalMode}
                    >
                      Approval Mode (draft-only)
                    </option>
                    <option value="autonomous" disabled>
                      Autonomous Mode (locked)
                    </option>
                  </select>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
