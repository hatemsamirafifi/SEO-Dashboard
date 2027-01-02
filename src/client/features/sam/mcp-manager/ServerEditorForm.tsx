import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { saveExternalMcpConnectionFn } from "@/serverFunctions/samCapabilities";
import {
  externalMcpCostClassSchema,
  externalMcpTransportSchema,
  type ExternalMcpCostClass,
  type ExternalMcpPublicConnection,
  type ExternalMcpScopeInput,
  type ExternalMcpTransport,
} from "@/shared/samExternalMcp";
import type { McpServerTemplate } from "@/shared/samExternalMcpImportExport";
import {
  buildWordPressMcpEndpointUrl,
  getWordPressSiteUrlFromEndpoint,
  isWordPressWriteEndpoint,
  type WordPressPermalinkMode,
  type WordPressServerChannel,
} from "@/shared/samWordPressEndpoint";
import {
  buildCredentialPayload,
  emptyCredentialDraft,
  SamExternalMcpCredentialFields,
} from "../skills/SamExternalMcpCredentialFields";
import { SamWordPressEndpointFields } from "../skills/SamWordPressEndpointFields";

function getInitialFormState(
  editing: ExternalMcpPublicConnection | null,
  template: McpServerTemplate | null,
) {
  const kind = editing?.kind ?? template?.kind ?? "generic_mcp";
  const wpChannel: WordPressServerChannel =
    editing?.kind === "wordpress"
      ? isWordPressWriteEndpoint(editing.endpointUrl)
        ? "write"
        : "read"
      : (template?.wpChannel ?? "read");
  return {
    kind,
    transport: editing?.transport ?? template?.transport ?? "streamable_http",
    wpChannel,
    siteUrl:
      editing?.kind === "wordpress"
        ? (getWordPressSiteUrlFromEndpoint(editing.endpointUrl) ?? "")
        : "",
    name: editing?.name ?? "",
    description: editing?.description ?? "",
    endpointUrl: editing?.endpointUrl ?? "",
    costClass: editing?.costClass ?? ("unknown" as ExternalMcpCostClass),
    maxTimeoutMs: editing?.maxTimeoutMs ?? 20_000,
    authKind: editing?.authKind ?? template?.authKind ?? "none",
  };
}

export function ServerEditorForm({
  scope,
  editing,
  template,
  onCancel,
  onSaved,
}: {
  scope: ExternalMcpScopeInput;
  editing: ExternalMcpPublicConnection | null;
  template: McpServerTemplate | null;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const initial = getInitialFormState(editing, template);
  const [kind, setKind] = useState<"generic_mcp" | "wordpress">(initial.kind);
  const [transport, setTransport] = useState<ExternalMcpTransport>(
    initial.transport,
  );
  const [wpChannel, setWpChannel] = useState<WordPressServerChannel>(
    initial.wpChannel,
  );
  const [siteUrl, setSiteUrl] = useState(initial.siteUrl);
  const [permalinkMode, setPermalinkMode] =
    useState<WordPressPermalinkMode>("pretty");
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [endpointUrl, setEndpointUrl] = useState(initial.endpointUrl);
  const [costClass, setCostClass] = useState<ExternalMcpCostClass>(
    initial.costClass,
  );
  const [maxTimeoutMs, setMaxTimeoutMs] = useState(initial.maxTimeoutMs);
  const [credentialDraft, setCredentialDraft] = useState(() =>
    emptyCredentialDraft(initial.authKind),
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const validEndpoint =
    kind === "generic_mcp" ||
    getWordPressSiteUrlFromEndpoint(endpointUrl.trim()) !== null;

  function updateWordPressEndpoint(
    url: string,
    mode: WordPressPermalinkMode,
    channel: WordPressServerChannel = wpChannel,
  ) {
    const built = buildWordPressMcpEndpointUrl(url, mode, channel);
    setEndpointUrl(built.ok ? built.endpointUrl : "");
  }

  const saveMutation = useMutation({
    mutationFn: () => {
      const credential = buildCredentialPayload(credentialDraft);
      return saveExternalMcpConnectionFn({
        data: {
          scope,
          ...(editing ? { connectionId: editing.id } : {}),
          config: {
            kind,
            name: name.trim(),
            description: description.trim() || null,
            endpointUrl: endpointUrl.trim(),
            transport,
            authKind: credentialDraft.authKind,
            headerName:
              credentialDraft.authKind === "api_key_header"
                ? credentialDraft.headerName.trim()
                : null,
            costClass,
            maxTimeoutMs,
          },
          ...(credential ? { credential } : {}),
        },
      });
    },
    onSuccess: (res) => {
      if (res.ok) {
        onSaved(
          editing
            ? `Updated "${res.connection.name}". Re-test and re-enable after configuration changes.`
            : `Saved "${res.connection.name}". Connections start disabled until tested and tools are reviewed.`,
        );
      } else {
        setErrorMsg(`Save blocked: ${res.error}`);
      }
    },
  });

  return (
    <section className="space-y-3 rounded-lg border border-base-300 bg-base-100 p-4 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {editing ? "Edit MCP Server" : "Add MCP Server"}
        </h3>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
      {errorMsg ? (
        <div role="alert" className="alert alert-error py-1.5 text-xs">
          <span>{errorMsg}</span>
        </div>
      ) : null}
      <div className="grid gap-2 md:grid-cols-2">
        <label className="flex flex-col gap-1">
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
              if (next === "wordpress") {
                setTransport("streamable_http");
                updateWordPressEndpoint(siteUrl, permalinkMode);
              } else {
                setEndpointUrl("");
              }
            }}
          >
            <option value="generic_mcp">Generic MCP</option>
            <option value="wordpress">WordPress (Companion Plugin)</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">Transport</span>
          <select
            className="select select-sm select-bordered"
            value={transport}
            onChange={(event) => {
              const parsed = externalMcpTransportSchema.safeParse(
                event.target.value,
              );
              if (parsed.success) setTransport(parsed.data);
            }}
          >
            <option value="streamable_http">Streamable HTTP (HTTPS)</option>
            <option value="sse">SSE (HTTPS)</option>
            <option value="stdio" disabled>
              stdio / local command (unsupported)
            </option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">Connection name</span>
          <input
            className="input input-sm input-bordered"
            placeholder="e.g. Docs MCP server"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">Description (optional)</span>
          <input
            className="input input-sm input-bordered"
            placeholder="Short purpose or site note"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        {kind === "wordpress" ? (
          <SamWordPressEndpointFields
            siteUrl={siteUrl}
            siteEndpoint={
              siteUrl
                ? buildWordPressMcpEndpointUrl(
                    siteUrl,
                    permalinkMode,
                    wpChannel,
                  )
                : null
            }
            wpChannel={wpChannel}
            permalinkMode={permalinkMode}
            onSiteUrlChange={(nextUrl) => {
              setSiteUrl(nextUrl);
              updateWordPressEndpoint(nextUrl, permalinkMode);
            }}
            onChannelChange={(nextChannel) => {
              setWpChannel(nextChannel);
              updateWordPressEndpoint(siteUrl, permalinkMode, nextChannel);
            }}
            onPermalinkChange={(nextMode) => {
              setPermalinkMode(nextMode);
              updateWordPressEndpoint(siteUrl, nextMode, wpChannel);
            }}
          />
        ) : null}
        <label className="flex flex-col gap-1">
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
          idPrefix={`mgr-${editing?.id ?? "create"}-${scope.kind}`}
          draft={credentialDraft}
          onChange={setCredentialDraft}
        />
        <label className="flex flex-col gap-1">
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
        <label className="flex flex-col gap-1">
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
      <div className="flex flex-wrap gap-2">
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
          {editing ? "Save changes" : "Save connection"}
        </button>
        {editing ? (
          <span className="self-center text-[11px] text-base-content/60">
            Leave credential fields blank to keep the existing encrypted
            credential.
          </span>
        ) : null}
      </div>
    </section>
  );
}
