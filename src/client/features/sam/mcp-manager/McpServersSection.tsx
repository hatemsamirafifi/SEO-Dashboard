import { useQueryClient } from "@tanstack/react-query";
import { Plug, Plus, ShieldAlert } from "lucide-react";
import { useState } from "react";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpPublicConnection,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import {
  MCP_SERVER_TEMPLATES,
  UNSUPPORTED_MCP_TRANSPORTS,
  type McpServerTemplate,
} from "@/shared/samExternalMcpImportExport";
import { ManagedServerCard } from "./ManagedServerCard";
import { ServerEditorForm } from "./ServerEditorForm";

export function McpServersSection({
  scope,
  connections,
  egressEnabled,
  selectedConnectionId,
  onSelectConnection,
}: {
  scope: ExternalMcpScopeInput;
  connections: readonly ExternalMcpPublicConnection[];
  egressEnabled: boolean;
  selectedConnectionId?: string;
  onSelectConnection: (id: string | undefined) => void;
}) {
  const queryClient = useQueryClient();
  const scopeKey = externalMcpScopeQueryKey(scope);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(connections.length === 0);
  const [editing, setEditing] = useState<ExternalMcpPublicConnection | null>(
    null,
  );
  const [selectedTemplate, setSelectedTemplate] =
    useState<McpServerTemplate | null>(null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">MCP Servers &amp; Templates</h2>
          <p className="text-xs text-base-content/60">
            Connect multiple WordPress sites and compatible remote HTTPS MCP
            servers. Only runtime-supported transports are enabled.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-xs gap-1"
          onClick={() => {
            setEditing(null);
            setShowForm((prev) => !prev);
          }}
        >
          <Plus className="size-3" />
          Add MCP Server
        </button>
      </div>

      {statusMessage ? (
        <div role="status" className="alert alert-info py-2 text-xs">
          <span>{statusMessage}</span>
        </div>
      ) : null}

      <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-4">
        {MCP_SERVER_TEMPLATES.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            className="flex flex-col items-start gap-1 rounded-lg border border-base-300 bg-base-100 p-3 text-start text-xs transition hover:border-primary"
            onClick={() => {
              setEditing(null);
              setSelectedTemplate(tpl);
              setShowForm(true);
              setStatusMessage(`Template selected: ${tpl.label}`);
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <Plug className="size-3.5 text-primary" />
              {tpl.label}
            </div>
            <p className="text-[11px] text-base-content/65">
              {tpl.description}
            </p>
          </button>
        ))}
      </div>

      <details className="rounded-lg border border-base-300 bg-base-200/40 p-3 text-xs">
        <summary className="cursor-pointer font-medium">
          Unsupported transports (blocked for security)
        </summary>
        <div className="mt-2 grid gap-2 md:grid-cols-3">
          {UNSUPPORTED_MCP_TRANSPORTS.map((item) => (
            <div
              key={item.id}
              className="rounded border border-base-300 bg-base-100 p-2.5"
            >
              <div className="flex items-center gap-1 font-medium text-warning">
                <ShieldAlert className="size-3.5" />
                {item.label}
              </div>
              <p className="mt-1 text-[11px] text-base-content/65">
                {item.reason}
              </p>
            </div>
          ))}
        </div>
      </details>

      {showForm ? (
        <ServerEditorForm
          key={editing?.id ?? selectedTemplate?.id ?? "new"}
          scope={scope}
          editing={editing}
          template={selectedTemplate}
          onCancel={() => {
            setEditing(null);
            setShowForm(false);
          }}
          onSaved={(msg) => {
            setStatusMessage(msg);
            setEditing(null);
            setShowForm(false);
            void queryClient.invalidateQueries({ queryKey: scopeKey });
          }}
        />
      ) : null}

      <div className="space-y-2.5">
        {connections.length === 0 ? (
          <div className="rounded-lg border border-dashed border-base-300 p-6 text-center text-xs text-base-content/60">
            No MCP servers in this scope yet. Choose a template above to add
            one.
          </div>
        ) : (
          connections.map((conn) => (
            <ManagedServerCard
              key={conn.id}
              scope={scope}
              connection={conn}
              egressEnabled={egressEnabled}
              initialExpanded={
                selectedConnectionId === conn.id && conn.kind === "wordpress"
                  ? "wordpress"
                  : "none"
              }
              onEdit={() => {
                setEditing(conn);
                setShowForm(true);
              }}
              onStatusMessage={(msg) => {
                setStatusMessage(msg);
                onSelectConnection(conn.id);
              }}
            />
          ))
        )}
      </div>
    </div>
  );
}
