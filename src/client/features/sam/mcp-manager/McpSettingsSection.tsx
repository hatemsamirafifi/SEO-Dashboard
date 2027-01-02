import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, Upload } from "lucide-react";
import { useState } from "react";
import { importExternalMcpJsonFn } from "@/serverFunctions/samCapabilities";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpPublicConnection,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import {
  exportRedactedMcpJsonConfig,
  parseStandardMcpJsonConfig,
} from "@/shared/samExternalMcpImportExport";

export function McpSettingsSection({
  scope,
  connections,
}: {
  scope: ExternalMcpScopeInput;
  connections: readonly ExternalMcpPublicConnection[];
}) {
  const queryClient = useQueryClient();
  const scopeKey = externalMcpScopeQueryKey(scope);
  const [rawJson, setRawJson] = useState("");
  const [resultMessage, setResultMessage] = useState<string | null>(null);

  const preview = rawJson.trim() ? parseStandardMcpJsonConfig(rawJson) : null;

  const importMutation = useMutation({
    mutationFn: () => importExternalMcpJsonFn({ data: { scope, rawJson } }),
    onSuccess: (res) => {
      if (res.ok) {
        setResultMessage(
          `Imported ${res.imported.length} server(s) in disabled state (all secrets stripped). Rejected ${res.rejected.length} entr(ies).`,
        );
        if (res.imported.length > 0) setRawJson("");
        void queryClient.invalidateQueries({ queryKey: scopeKey });
      } else {
        setResultMessage(`Import blocked: ${res.error}`);
      }
    },
  });

  function handleExport() {
    const json = exportRedactedMcpJsonConfig(connections);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `openseo-mcp-${scope.kind === "project" ? scope.projectId : "standalone"}-redacted.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4 text-xs">
      <section className="space-y-2 rounded-lg border border-base-300 bg-base-100 p-4">
        <div className="flex items-center gap-2">
          <Upload className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">
            Import Standard MCP JSON Configuration
          </h2>
        </div>
        <p className="text-base-content/70">
          Paste a standard <code>{`{ "mcpServers": { ... } }`}</code> or{" "}
          <code>{`{ "servers": { ... } }`}</code> configuration. All credentials
          and secret headers are automatically stripped; imported servers start{" "}
          <strong>disabled</strong>. Unsupported transports (<code>stdio</code>,{" "}
          <code>command</code>, <code>args</code>, <code>ws://</code>) are
          rejected and never executed.
        </p>
        <textarea
          aria-label="MCP JSON configuration"
          dir="ltr"
          className="textarea textarea-bordered h-36 w-full font-mono text-[11px]"
          placeholder={`{\n  "mcpServers": {\n    "docs": { "url": "https://mcp.example.com/mcp" }\n  }\n}`}
          value={rawJson}
          onChange={(e) => setRawJson(e.target.value)}
        />
        {preview ? (
          <div className="space-y-1.5 rounded border border-base-300 bg-base-200/40 p-2.5">
            {!preview.ok ? (
              <p role="alert" className="text-error">
                {preview.error}
              </p>
            ) : (
              <>
                <p className="font-medium">
                  Preview: {preview.candidates.length} compatible ·{" "}
                  {preview.rejected.length} rejected
                </p>
                {preview.candidates.map((c) => (
                  <div key={c.key} className="text-[11px] text-success">
                    + <strong>{c.name}</strong> ({c.kind}, {c.transport})
                    {c.secretsStripped ? " · secrets stripped" : ""}
                    {c.needsCredentials
                      ? " · add credentials after import"
                      : ""}
                  </div>
                ))}
                {preview.rejected.map((r) => (
                  <div key={r.key} className="text-[11px] text-error">
                    × <strong>{r.key}</strong> [{r.reasonCode}]: {r.reason}
                  </div>
                ))}
              </>
            )}
          </div>
        ) : null}
        {resultMessage ? (
          <div role="status" className="alert alert-info py-2 text-xs">
            <span>{resultMessage}</span>
          </div>
        ) : null}
        <button
          type="button"
          className="btn btn-primary btn-xs gap-1"
          disabled={
            !preview?.ok ||
            preview.candidates.length === 0 ||
            importMutation.isPending
          }
          onClick={() => importMutation.mutate()}
        >
          <Upload className="size-3" />
          Import compatible servers
        </button>
      </section>

      <section className="space-y-2 rounded-lg border border-base-300 bg-base-100 p-4">
        <div className="flex items-center gap-2">
          <Download className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">
            Export Redacted Configuration
          </h2>
        </div>
        <p className="text-base-content/70">
          Downloads all {connections.length} connection(s) in this scope as
          standard MCP JSON with every token, API key, and Application Password
          replaced by <code>&lt;REDACTED&gt;</code>.
        </p>
        <button
          type="button"
          className="btn btn-outline btn-xs gap-1"
          disabled={connections.length === 0}
          onClick={handleExport}
        >
          <Download className="size-3" />
          Export redacted JSON
        </button>
      </section>
    </div>
  );
}
