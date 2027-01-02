import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, RefreshCw, ShieldAlert } from "lucide-react";
import { useState } from "react";
import {
  refreshExternalMcpCatalogFn,
  setExternalMcpToolGrantFn,
} from "@/serverFunctions/samCapabilities";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpPublicConnection,
  type ExternalMcpPublicTool,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";

function prettyJson(raw: string | undefined): string {
  if (!raw) return "{}";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export function McpToolsSection({
  scope,
  connections,
  tools,
  egressEnabled,
  isLoading,
}: {
  scope: ExternalMcpScopeInput;
  connections: readonly ExternalMcpPublicConnection[];
  tools: readonly ExternalMcpPublicTool[];
  egressEnabled: boolean;
  isLoading: boolean;
}) {
  const queryClient = useQueryClient();
  const scopeKey = externalMcpScopeQueryKey(scope);
  const [connectionFilter, setConnectionFilter] = useState("all");
  const [riskFilter, setRiskFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [expandedToolId, setExpandedToolId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const connById = new Map(connections.map((c) => [c.id, c]));

  const refreshMutation = useMutation({
    mutationFn: (connectionId: string) =>
      refreshExternalMcpCatalogFn({ data: { scope, connectionId } }),
    onSuccess: (res) => {
      setStatusMessage(
        res.ok
          ? `Catalog v${res.catalogVersion} refreshed (${res.toolCount} tool(s)). Affected pending approvals marked stale.`
          : `Catalog refresh failed: ${res.error}`,
      );
      void queryClient.invalidateQueries({ queryKey: scopeKey });
    },
  });

  const grantMutation = useMutation({
    mutationFn: (input: {
      tool: ExternalMcpPublicTool;
      effect: "allow_read" | "allow_write_with_approval" | "deny";
    }) =>
      setExternalMcpToolGrantFn({
        data: {
          scope,
          connectionId: input.tool.connectionId ?? "",
          toolId: input.tool.id,
          effect: input.effect,
          schemaFingerprint: input.tool.schemaFingerprint,
        },
      }),
    onSuccess: (res) => {
      setStatusMessage(
        res.ok
          ? `Updated tool grant (${res.grantEffect}).`
          : `Grant update blocked: ${res.error}`,
      );
      void queryClient.invalidateQueries({ queryKey: scopeKey });
    },
  });

  const filtered = tools.filter((tool) => {
    if (connectionFilter !== "all" && tool.connectionId !== connectionFilter) {
      return false;
    }
    const risk = tool.riskClass ?? "unknown";
    if (riskFilter !== "all" && risk !== riskFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return [
      tool.remoteName,
      tool.abilitySlug ?? "",
      tool.description,
      tool.connectionName ?? "",
    ]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="space-y-3 text-xs">
      <div role="status" className="alert alert-warning py-2 text-xs">
        <ShieldAlert className="size-4 shrink-0" />
        <span>
          Remote tool annotations are treated as <strong>untrusted</strong>.
          Unknown or unclassified tools never receive write execution grants by
          default. Any schema or grant change invalidates affected pending
          approvals.
        </span>
      </div>

      {statusMessage ? (
        <div role="status" className="alert alert-info py-2 text-xs">
          <span>{statusMessage}</span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Search tools"
          className="input input-xs input-bordered min-w-44 flex-1"
          placeholder="Search tool name, ability slug, or description…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Filter tools by server"
          className="select select-xs select-bordered"
          value={connectionFilter}
          onChange={(e) => setConnectionFilter(e.target.value)}
        >
          <option value="all">All servers</option>
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter tools by classification"
          className="select select-xs select-bordered"
          value={riskFilter}
          onChange={(e) => setRiskFilter(e.target.value)}
        >
          <option value="all">All classifications</option>
          <option value="read">Read eligible</option>
          <option value="write_draft_approval">Write (approval-gated)</option>
          <option value="unknown">Unknown / blocked</option>
        </select>
        {connectionFilter !== "all" ? (
          <button
            type="button"
            className="btn btn-outline btn-xs gap-1"
            disabled={!egressEnabled || refreshMutation.isPending}
            onClick={() => refreshMutation.mutate(connectionFilter)}
          >
            <RefreshCw className="size-3" />
            Refresh catalog
          </button>
        ) : null}
      </div>

      {isLoading ? (
        <p className="text-base-content/60">Loading discovered tools…</p>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-base-300 p-6 text-center text-base-content/60">
          No discovered tools match the active filters. Refresh a connected
          server&apos;s catalog to inspect available tools.
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((tool) => {
            const conn = tool.connectionId
              ? connById.get(tool.connectionId)
              : undefined;
            const isDisconnected = conn?.status === "disconnected";
            const grantedRead =
              tool.grantEffect === "allow_read" && tool.grantMatchesSchema;
            const grantedWrite =
              tool.grantEffect === "allow_write_with_approval" &&
              tool.grantMatchesSchema;
            const granted = grantedRead || grantedWrite;
            const isExpanded =
              expandedToolId === `${tool.connectionId}:${tool.id}`;

            return (
              <article
                key={`${tool.connectionId}:${tool.id}`}
                className="space-y-2 rounded-lg border border-base-300 bg-base-100 p-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <code className="font-mono font-semibold" dir="ltr">
                        {tool.remoteName}
                      </code>
                      <span className="badge badge-xs badge-outline">
                        {tool.connectionName ?? "Server"}
                      </span>
                      <span className="badge badge-xs badge-ghost">
                        {tool.sideEffectHint}
                      </span>
                      <span
                        className={`badge badge-xs ${
                          tool.riskClass === "write_draft_approval"
                            ? "badge-warning"
                            : tool.riskClass === "read"
                              ? "badge-info"
                              : "badge-ghost"
                        }`}
                      >
                        {tool.riskClass ?? "unknown"}
                      </span>
                      <span
                        className={`badge badge-xs ${
                          granted ? "badge-success" : "badge-warning"
                        }`}
                      >
                        {grantedRead
                          ? "allow_read"
                          : grantedWrite
                            ? "allow_write_with_approval"
                            : "ungranted"}
                      </span>
                    </div>
                    <p className="text-base-content/75">{tool.description}</p>
                    <div className="text-[11px] text-base-content/55" dir="ltr">
                      v{tool.catalogVersion} · schema{" "}
                      {tool.schemaFingerprint.slice(0, 12)}
                      {tool.lastSeenAt
                        ? ` · seen ${tool.lastSeenAt.slice(0, 19).replace("T", " ")}`
                        : ""}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs gap-1"
                      onClick={() =>
                        setExpandedToolId(
                          isExpanded ? null : `${tool.connectionId}:${tool.id}`,
                        )
                      }
                    >
                      Schema
                      {isExpanded ? (
                        <ChevronUp className="size-3" />
                      ) : (
                        <ChevronDown className="size-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline btn-xs"
                      disabled={
                        isDisconnected ||
                        !tool.isReadEligible ||
                        grantedRead ||
                        grantMutation.isPending
                      }
                      onClick={() =>
                        grantMutation.mutate({ tool, effect: "allow_read" })
                      }
                    >
                      Allow read
                    </button>
                    {tool.isWriteEligible ? (
                      <button
                        type="button"
                        className="btn btn-outline btn-warning btn-xs"
                        disabled={
                          isDisconnected ||
                          grantedWrite ||
                          grantMutation.isPending
                        }
                        onClick={() =>
                          grantMutation.mutate({
                            tool,
                            effect: "allow_write_with_approval",
                          })
                        }
                      >
                        Allow with approval
                      </button>
                    ) : null}
                    {granted ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs text-error"
                        disabled={isDisconnected || grantMutation.isPending}
                        onClick={() =>
                          grantMutation.mutate({ tool, effect: "deny" })
                        }
                      >
                        Revoke
                      </button>
                    ) : null}
                  </div>
                </div>
                {isExpanded ? (
                  <pre
                    dir="ltr"
                    className="max-h-60 overflow-auto rounded border border-base-300 bg-base-200/60 p-2 font-mono text-[11px]"
                  >
                    {prettyJson(tool.inputSchemaJson)}
                  </pre>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
