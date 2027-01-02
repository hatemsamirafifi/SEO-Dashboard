import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getWordPressSiteCapabilitiesFn,
  setExternalMcpExecutionModeFn,
  verifyWordPressSiteIdentityFn,
} from "@/serverFunctions/samCapabilities";
import { isWordPressWriteEndpoint } from "@/shared/samWordPressEndpoint";
import { SamWordPressApprovalQueue } from "./SamWordPressApprovalQueue";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpPublicConnection,
  type ExternalMcpScopeInput,
  type WordPressSiteSnapshotPublic,
} from "@/shared/samExternalMcp";

import { SamWordPressPreview } from "./SamWordPressPreview";

const statusLabels = {
  granted: "Granted",
  discovered_ungranted: "Discovered · needs grant",
  missing: "Missing",
  schema_changed: "Schema changed · needs review",
  blocked_unknown: "Blocked",
} as const;

const supportLabels = {
  supported: "Supported",
  supported_read: "Supported for reads",
  supported_draft_write: "Supported for draft writes",
  detection_only: "Detection only",
  ownership_detection_only: "Ownership detection only",
  inactive: "Inactive",
} as const;

export function SamWordPressDetailsDrawer({
  id,
  scope,
  connection,
  canRead,
}: {
  id: string;
  scope: ExternalMcpScopeInput;
  connection: ExternalMcpPublicConnection;
  canRead: boolean;
}) {
  const queryClient = useQueryClient();
  const ref = { scope, connectionId: connection.id };
  const queryKey = [
    ...externalMcpScopeQueryKey(scope),
    "wordpress",
    connection.id,
  ];
  const capabilities = useQuery({
    queryKey,
    queryFn: () => getWordPressSiteCapabilitiesFn({ data: ref }),
  });
  const verify = useMutation({
    mutationFn: () => verifyWordPressSiteIdentityFn({ data: ref }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });
  const modeMutation = useMutation({
    mutationFn: (executionMode: "analysis_only" | "approval_required") =>
      setExternalMcpExecutionModeFn({ data: { ...ref, executionMode } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: externalMcpScopeQueryKey(scope),
      });
    },
  });
  const isWriteServer = isWordPressWriteEndpoint(connection.endpointUrl);
  const data = capabilities.data?.ok ? capabilities.data : null;
  const canVerify =
    canRead &&
    !!data?.toolStatuses.some(
      ({ abilitySlug, status }) =>
        abilitySlug === "openseo/get-site-identity" && status === "granted",
    );

  return (
    <section
      id={id}
      aria-label="WordPress capabilities"
      className="space-y-3 border-t border-base-300 pt-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-outline btn-xs"
          onClick={() => verify.mutate()}
          disabled={!canVerify || verify.isPending}
        >
          {verify.isPending ? "Verifying…" : "Verify site identity"}
        </button>
        <span role="status">
          {capabilities.isPending ? "Loading WordPress capabilities…" : null}
          {verify.data?.ok ? "WordPress site identity verified." : null}
        </span>
      </div>
      {!canRead ? (
        <p>
          Enable the connection and external MCP access to use live WordPress
          reads.
        </p>
      ) : null}
      {canRead && data && !canVerify ? (
        <p>Refresh the catalog and grant the site identity ability in Tools.</p>
      ) : null}
      {capabilities.data?.ok === false ? (
        <p role="alert" className="text-error">
          {capabilities.data.error}
        </p>
      ) : null}
      {verify.data?.ok === false ? (
        <p role="alert" className="text-error">
          {verify.data.error}
        </p>
      ) : null}
      {capabilities.isError || verify.isError ? (
        <p role="alert" className="text-error">
          The WordPress request failed. Try again.
        </p>
      ) : null}
      {data?.snapshot ? <WordPressSnapshot snapshot={data.snapshot} /> : null}
      {data && !data.snapshot ? (
        <p>No verified WordPress site identity yet.</p>
      ) : null}
      {data ? (
        <>
          <div className="overflow-x-auto">
            <table className="table table-xs">
              <caption className="text-start font-medium">
                OpenSEO read abilities
              </caption>
              <thead>
                <tr>
                  <th scope="col">Tool</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.toolStatuses.map((tool) => (
                  <tr key={tool.abilitySlug ?? tool.name}>
                    <td dir="ltr" className="break-all font-mono">
                      {tool.name}
                    </td>
                    <td>{statusLabels[tool.status]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canRead ? (
            <SamWordPressPreview
              refInput={ref}
              grantedSlugs={data.toolStatuses.flatMap((tool) =>
                tool.abilitySlug && tool.status === "granted"
                  ? [tool.abilitySlug]
                  : [],
              )}
            />
          ) : null}
          {isWriteServer ? (
            <div className="space-y-2 border-t border-base-300 pt-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <label className="font-medium" htmlFor={`${id}-mode`}>
                  Execution mode
                </label>
                <select
                  id={`${id}-mode`}
                  className="select select-xs select-bordered"
                  value={connection.executionMode}
                  disabled={modeMutation.isPending}
                  onChange={(event) => {
                    const next =
                      event.target.value === "approval_required"
                        ? "approval_required"
                        : "analysis_only";
                    modeMutation.mutate(next);
                  }}
                >
                  <option value="analysis_only">
                    Analysis only (no writes)
                  </option>
                  <option value="approval_required">
                    Approval Mode (draft-only writes)
                  </option>
                  <option value="autonomous" disabled>
                    Autonomous mode (disabled)
                  </option>
                </select>
                <span className="text-base-content/60">
                  Publishing &amp; scheduling stay disabled in Phase 3.
                </span>
              </div>
              {modeMutation.data?.ok === false ? (
                <p role="alert" className="text-error">
                  {modeMutation.data.error}
                </p>
              ) : null}
              <SamWordPressApprovalQueue
                scope={scope}
                connection={connection}
                canExecute={
                  canRead && connection.executionMode === "approval_required"
                }
              />
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function WordPressSnapshot({
  snapshot,
}: {
  snapshot: WordPressSiteSnapshotPublic;
}) {
  const { site, detectedPlugins, contentTypes } = snapshot;
  const fields = [
    ["WordPress", site.wpVersion],
    ["PHP", site.phpVersion],
    ["MCP Adapter", site.mcpAdapterVersion ?? "Unknown"],
    ["Companion", site.companionVersion],
    ["Contract", site.contractVersion],
    ["Locale", site.locale],
    ["Timezone", site.timezone],
    [
      "Read scopes",
      [site.readPublicGranted && "Public", site.readPrivateGranted && "Private"]
        .filter(Boolean)
        .join(", ") || "None",
    ],
  ];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <strong dir="auto">{site.siteName}</strong>
        {site.isMultisite ? (
          <span className="badge badge-xs badge-outline">
            Multisite · blog {site.blogId}
          </span>
        ) : null}
        {site.isSubdirectoryInstall ? (
          <span className="badge badge-xs badge-outline">Subdirectory</span>
        ) : null}
      </div>
      <p className="break-all" dir="ltr">
        {site.siteUrl}
      </p>
      <p>
        Last verified{" "}
        <time dateTime={site.lastVerifiedAt}>
          {new Date(site.lastVerifiedAt).toLocaleString()}
        </time>
      </p>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt className="text-base-content/70">{label}</dt>
            <dd dir="auto">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="overflow-x-auto">
        <table className="table table-xs">
          <caption className="text-start font-medium">
            Detected plugins and builders
          </caption>
          <thead>
            <tr>
              <th scope="col">Plugin</th>
              <th scope="col">Version</th>
              <th scope="col">Support</th>
            </tr>
          </thead>
          <tbody>
            {detectedPlugins.map((plugin) => (
              <tr key={plugin.pluginSlug}>
                <td>
                  <bdi>{plugin.displayName}</bdi>
                </td>
                <td dir="ltr">{plugin.version ?? "—"}</td>
                <td>{supportLabels[plugin.supportStatus]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {snapshot.elementorDetected ? (
        <p className="alert alert-warning py-2">
          Elementor support is limited to detecting content ownership.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1">
        <span className="font-medium">Eligible content types</span>
        {contentTypes
          .filter((type) => type.readable)
          .map((type) => (
            <span
              key={type.postType}
              className="badge badge-xs badge-outline"
              dir="auto"
            >
              {type.label}
            </span>
          ))}
        {!contentTypes.some((type) => type.readable) ? (
          <span>None reported</span>
        ) : null}
      </div>
    </div>
  );
}
