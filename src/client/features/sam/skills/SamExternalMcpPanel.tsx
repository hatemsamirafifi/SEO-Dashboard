import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plug, Plus, ShieldCheck } from "lucide-react";
import { useState } from "react";
import {
  getExternalMcpStatusAndConnectionsFn,
  saveExternalMcpConnectionFn,
} from "@/serverFunctions/samCapabilities";
import {
  externalMcpCostClassSchema,
  externalMcpScopeQueryKey,
  type ExternalMcpCostClass,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import {
  buildWordPressMcpEndpointUrl,
  getWordPressSiteUrlFromEndpoint,
  wordPressPermalinkModeSchema,
  type WordPressPermalinkMode,
} from "@/shared/samWordPressEndpoint";
import { SamExternalMcpConnectionCard } from "./SamExternalMcpConnectionCard";
import {
  buildCredentialPayload,
  emptyCredentialDraft,
  SamExternalMcpCredentialFields,
} from "./SamExternalMcpCredentialFields";
import { SamExternalMcpLegacySection } from "./SamExternalMcpLegacySection";

export function SamExternalMcpPanel({
  scope,
}: {
  scope: ExternalMcpScopeInput;
}) {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<"generic_mcp" | "wordpress">("generic_mcp");
  const [siteUrl, setSiteUrl] = useState("");
  const [permalinkMode, setPermalinkMode] =
    useState<WordPressPermalinkMode>("pretty");
  const [name, setName] = useState("");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [costClass, setCostClass] = useState<ExternalMcpCostClass>("unknown");
  const [maxTimeoutMs, setMaxTimeoutMs] = useState(20_000);
  const [credentialDraft, setCredentialDraft] = useState(() =>
    emptyCredentialDraft("none"),
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const scopeKey = externalMcpScopeQueryKey(scope);

  const siteEndpoint = siteUrl
    ? buildWordPressMcpEndpointUrl(siteUrl, permalinkMode)
    : null;
  const validEndpoint =
    kind === "generic_mcp" ||
    getWordPressSiteUrlFromEndpoint(endpointUrl.trim()) !== null;

  function updateWordPressEndpoint(url: string, mode: WordPressPermalinkMode) {
    const built = buildWordPressMcpEndpointUrl(url, mode);
    setEndpointUrl(built.ok ? built.endpointUrl : "");
  }

  const statusQuery = useQuery({
    queryKey: scopeKey,
    queryFn: () => getExternalMcpStatusAndConnectionsFn({ data: scope }),
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      saveExternalMcpConnectionFn({
        data: {
          scope,
          config: {
            kind,
            name: name.trim(),
            endpointUrl: endpointUrl.trim(),
            transport: "streamable_http",
            authKind: credentialDraft.authKind,
            headerName:
              credentialDraft.authKind === "api_key_header"
                ? credentialDraft.headerName.trim()
                : null,
            costClass,
            maxTimeoutMs,
          },
          credential: buildCredentialPayload(credentialDraft),
        },
      }),
    onSuccess: (res) => {
      if (res.ok) {
        setName("");
        setEndpointUrl("");
        setSiteUrl("");
        setCredentialDraft(
          emptyCredentialDraft(
            kind === "wordpress" ? "basic_app_password" : "none",
          ),
        );
        setStatusMessage(
          `Saved "${res.connection.name}". Connections start disabled until tested and tools are reviewed.`,
        );
        void queryClient.invalidateQueries({ queryKey: scopeKey });
      } else {
        setStatusMessage(`Save blocked: ${res.error}`);
      }
    },
  });

  const payload = statusQuery.data?.ok ? statusQuery.data : null;
  const egressEnabled = payload?.egressPolicy.enabled ?? false;
  const egressMode = payload?.egressPolicy.mode ?? "disabled";
  const connections = payload?.connections ?? [];
  const canManageQuarantine = payload?.canManageQuarantine ?? false;

  return (
    <section className="space-y-4 rounded-lg border border-base-300 bg-base-200/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Plug className="size-4 text-primary" />
          <h3 className="text-sm font-semibold">
            External MCP Connections (
            {scope.kind === "project" ? "Project-scoped" : "Standalone owner"})
          </h3>
        </div>
        <span className="badge badge-xs badge-outline gap-1">
          <ShieldCheck className="size-3" />
          Read-only
        </span>
      </div>

      {!egressEnabled ? (
        <div role="status" className="alert alert-warning py-2 text-xs">
          <span>
            Outbound external MCP execution is currently{" "}
            <strong>disabled</strong> (mode: <code>{egressMode}</code>). You can
            stage connections and review policy safely; live probes and tool
            calls remain blocked until connect-time egress enforcement is
            enabled.
          </span>
        </div>
      ) : null}

      <p className="text-xs text-base-content/70">
        Connections are isolated strictly to{" "}
        {scope.kind === "project"
          ? "this project"
          : "your standalone SAM account"}
        . Endpoints require HTTPS and pass SSRF checks, credentials are
        encrypted at rest and never returned, and newly discovered tools stay
        blocked until explicitly granted read-only access.
      </p>

      {kind === "wordpress" ? <WordPressSetupChecklist /> : null}

      <div className="grid gap-2 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">Connection type</span>
          <select
            className="select select-sm select-bordered"
            value={kind}
            onChange={(event) => {
              const next =
                event.target.value === "wordpress"
                  ? "wordpress"
                  : "generic_mcp";
              setKind(next);
              setCredentialDraft(
                emptyCredentialDraft(
                  next === "wordpress" ? "basic_app_password" : "none",
                ),
              );
              if (next === "wordpress")
                updateWordPressEndpoint(siteUrl, permalinkMode);
              else setEndpointUrl("");
            }}
          >
            <option value="generic_mcp">Generic MCP</option>
            <option value="wordpress">WordPress (Companion Plugin)</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">Connection name</span>
          <input
            className="input input-sm input-bordered"
            placeholder="e.g. Docs MCP server"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {kind === "wordpress" ? (
          <>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium">WordPress site URL</span>
              <input
                className="input input-sm input-bordered"
                dir="ltr"
                placeholder="https://example.com/blog"
                value={siteUrl}
                aria-invalid={siteEndpoint?.ok === false}
                onChange={(event) => {
                  setSiteUrl(event.target.value);
                  updateWordPressEndpoint(event.target.value, permalinkMode);
                }}
              />
              {siteEndpoint?.ok === false ? (
                <span role="alert" className="text-error">
                  {siteEndpoint.error}
                </span>
              ) : null}
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium">Permalink mode</span>
              <select
                className="select select-sm select-bordered"
                dir="ltr"
                value={permalinkMode}
                onChange={(event) => {
                  const mode = wordPressPermalinkModeSchema.parse(
                    event.target.value,
                  );
                  setPermalinkMode(mode);
                  updateWordPressEndpoint(siteUrl, mode);
                }}
              >
                <option value="pretty">
                  Pretty /wp-json/openseo-mcp/v1/mcp
                </option>
                <option value="plain">
                  Plain /?rest_route=/openseo-mcp/v1/mcp
                </option>
              </select>
            </label>
          </>
        ) : null}
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">HTTPS MCP endpoint</span>
          <input
            className="input input-sm input-bordered"
            dir="ltr"
            placeholder="https://mcp.example.com/mcp"
            aria-invalid={Boolean(endpointUrl) && !validEndpoint}
            value={endpointUrl}
            onChange={(e) => setEndpointUrl(e.target.value)}
          />
          {endpointUrl && !validEndpoint ? (
            <span role="alert" className="text-error">
              Use a dedicated HTTPS OpenSEO WordPress MCP endpoint.
            </span>
          ) : null}
        </label>
        <SamExternalMcpCredentialFields
          idPrefix={`create-${scope.kind}`}
          draft={credentialDraft}
          onChange={setCredentialDraft}
        />
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">Cost class</span>
          <select
            className="select select-sm select-bordered"
            value={costClass}
            onChange={(e) => {
              const parsed = externalMcpCostClassSchema.safeParse(
                e.target.value,
              );
              if (parsed.success) setCostClass(parsed.data);
            }}
          >
            <option value="free">Free</option>
            <option value="configured_quota">Configured quota</option>
            <option value="paid">Paid</option>
            <option value="unknown">Unknown cost</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">Timeout (ms)</span>
          <input
            type="number"
            min={1000}
            max={120000}
            step={1000}
            dir="ltr"
            className="input input-sm input-bordered"
            value={maxTimeoutMs}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (Number.isFinite(next)) setMaxTimeoutMs(next);
            }}
          />
        </label>
      </div>

      <button
        type="button"
        className="btn btn-primary btn-xs gap-1"
        disabled={
          !name.trim() ||
          !endpointUrl.trim() ||
          !validEndpoint ||
          saveMutation.isPending
        }
        onClick={() => saveMutation.mutate()}
      >
        <Plus className="size-3" />
        Add connection
      </button>

      {statusMessage ? (
        <div role="status" className="alert alert-info py-2 text-xs">
          <span>{statusMessage}</span>
        </div>
      ) : null}

      {statusQuery.data && !statusQuery.data.ok ? (
        <div role="alert" className="alert alert-error py-2 text-xs">
          <span>{statusQuery.data.error}</span>
        </div>
      ) : null}

      <div className="space-y-2">
        {connections.map((connection) => (
          <SamExternalMcpConnectionCard
            key={connection.id}
            scope={scope}
            connection={connection}
            egressEnabled={egressEnabled}
            onStatusMessage={setStatusMessage}
          />
        ))}
        {!statusQuery.isLoading && connections.length === 0 ? (
          <p className="text-xs text-base-content/60">
            No connections configured for this scope yet.
          </p>
        ) : null}
      </div>

      {canManageQuarantine ? (
        <SamExternalMcpLegacySection
          scope={scope}
          egressEnabled={egressEnabled}
          onStatusMessage={setStatusMessage}
        />
      ) : null}
    </section>
  );
}

function WordPressSetupChecklist() {
  return (
    <details className="rounded border border-base-300 p-2 text-xs">
      <summary className="cursor-pointer font-medium">
        WordPress setup checklist
      </summary>
      <ol className="mt-2 list-decimal space-y-1 ps-5">
        <li>
          Install OpenSEO WordPress Companion and the official MCP Adapter 0.7.4
          or newer.
        </li>
        <li>
          Create a dedicated user with the <code>openseo_seo_reader</code> role
          and zero editorial write permissions.
        </li>
        <li>Generate an Application Password for that user.</li>
        <li>
          Enter the username and Application Password below. Test and enable the
          connection, then refresh its catalog and grant the site identity
          ability in Tools before verifying.
        </li>
      </ol>
    </details>
  );
}
