import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Plug, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  deleteExternalMcpServerFn,
  listExternalMcpServersFn,
  saveExternalMcpServerFn,
  testExternalMcpServerFn,
} from "@/serverFunctions/samCapabilities";
import {
  externalMcpAuthTypeSchema,
  externalMcpCostClassSchema,
  type ExternalMcpAuthType,
} from "@/shared/samExternalMcp";

export function SamExternalMcpPanel() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [authType, setAuthType] = useState<ExternalMcpAuthType>("none");
  const [headerName, setHeaderName] = useState("x-api-key");
  const [credential, setCredential] = useState("");
  const [allowedTools, setAllowedTools] = useState("");
  const [costClass, setCostClass] = useState<
    "free" | "configured_quota" | "paid" | "unknown"
  >("unknown");
  const [testMessage, setTestMessage] = useState<string | null>(null);

  const serversQuery = useQuery({
    queryKey: ["sam", "external-mcp"],
    queryFn: () => listExternalMcpServersFn(),
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      saveExternalMcpServerFn({
        data: {
          name,
          endpointUrl,
          transport: "streamable_http",
          enabled: true,
          authType,
          headerName: authType === "api_key_header" ? headerName : null,
          credential: authType === "none" ? null : credential || undefined,
          allowedTools: allowedTools
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean),
          blockedTools: [],
          readOnlyTools: [],
          requireApprovalForWrites: true,
          maxTimeoutMs: 20_000,
          costClass,
        },
      }),
    onSuccess: () => {
      setName("");
      setEndpointUrl("");
      setCredential("");
      setAllowedTools("");
      void queryClient.invalidateQueries({ queryKey: ["sam", "external-mcp"] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (serverId: string) =>
      deleteExternalMcpServerFn({ data: { serverId } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["sam", "external-mcp"] });
    },
  });

  const testMutation = useMutation({
    mutationFn: (serverId: string) =>
      testExternalMcpServerFn({ data: { serverId } }),
    onSuccess: (res) => {
      setTestMessage(
        res.ok
          ? `Connected: discovered ${res.toolCount} tool(s).`
          : `Failed: ${res.error ?? "unknown error"}`,
      );
    },
  });

  return (
    <section className="space-y-4 rounded-lg border border-base-300 bg-base-200/40 p-4">
      <div className="flex items-center gap-2">
        <Plug className="size-4 text-primary" />
        <h3 className="text-sm font-semibold">External MCP Servers</h3>
      </div>
      <p className="text-xs text-base-content/70">
        Connect authorized remote MCP servers. Endpoints pass SSRF validation,
        credentials are encrypted at rest, write/paid tools require explicit
        approval, and remote outputs are treated as untrusted data.
      </p>

      <div className="grid gap-2 md:grid-cols-2">
        <input
          className="input input-sm"
          placeholder="Server name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="input input-sm"
          dir="ltr"
          placeholder="https://mcp.example.com/mcp"
          value={endpointUrl}
          onChange={(e) => setEndpointUrl(e.target.value)}
        />
        <select
          className="select select-sm"
          value={authType}
          onChange={(e) => {
            const parsed = externalMcpAuthTypeSchema.safeParse(e.target.value);
            if (parsed.success) setAuthType(parsed.data);
          }}
        >
          <option value="none">No auth</option>
          <option value="bearer">Bearer token</option>
          <option value="api_key_header">API key header</option>
        </select>
        <select
          className="select select-sm"
          value={costClass}
          onChange={(e) => {
            const parsed = externalMcpCostClassSchema.safeParse(e.target.value);
            if (parsed.success) setCostClass(parsed.data);
          }}
        >
          <option value="free">Free</option>
          <option value="configured_quota">Configured quota</option>
          <option value="paid">Paid (requires approval)</option>
          <option value="unknown">Unknown cost</option>
        </select>
        {authType === "api_key_header" ? (
          <input
            className="input input-sm"
            placeholder="Header name (e.g. x-api-key)"
            value={headerName}
            onChange={(e) => setHeaderName(e.target.value)}
          />
        ) : null}
        {authType !== "none" ? (
          <input
            type="password"
            className="input input-sm"
            placeholder="Secret token / API key (encrypted)"
            value={credential}
            onChange={(e) => setCredential(e.target.value)}
          />
        ) : null}
        <input
          className="input input-sm md:col-span-2"
          placeholder="Allowed tools (comma-separated, leave blank for discovery)"
          value={allowedTools}
          onChange={(e) => setAllowedTools(e.target.value)}
        />
      </div>

      <button
        type="button"
        className="btn btn-primary btn-xs gap-1"
        disabled={!name.trim() || !endpointUrl.trim() || saveMutation.isPending}
        onClick={() => saveMutation.mutate()}
      >
        <Plus className="size-3" />
        Add MCP server
      </button>

      {testMessage ? (
        <p className="text-xs text-base-content/80">{testMessage}</p>
      ) : null}

      <div className="space-y-2">
        {(serversQuery.data ?? []).map((server) => (
          <div
            key={server.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded border border-base-300 bg-base-100 p-2.5 text-xs"
          >
            <div>
              <div className="font-medium">{server.name}</div>
              <div className="text-base-content/60" dir="ltr">
                {server.endpointUrl} · {server.costClass} ·{" "}
                {server.hasCredential ? "credentials stored" : "no secret"}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => testMutation.mutate(server.id)}
              >
                Test
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs text-error"
                onClick={() => deleteMutation.mutate(server.id)}
              >
                <Trash2 className="size-3" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
