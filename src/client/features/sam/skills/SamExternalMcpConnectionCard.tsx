import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronUp,
  KeyRound,
  Power,
  RefreshCw,
  Unplug,
} from "lucide-react";
import { useId, useState } from "react";
import {
  disconnectExternalMcpConnectionFn,
  refreshExternalMcpCatalogFn,
  setExternalMcpConnectionEnabledFn,
  testExternalMcpConnectionFn,
} from "@/serverFunctions/samCapabilities";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpPublicConnection,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import {
  SamExternalMcpActivityDrawer,
  SamExternalMcpRotateDrawer,
  SamExternalMcpToolsDrawer,
} from "./SamExternalMcpConnectionPanels";

import { SamWordPressDetailsDrawer } from "./SamWordPressDetailsDrawer";

export function SamExternalMcpConnectionCard({
  scope,
  connection,
  egressEnabled,
  onStatusMessage,
}: {
  scope: ExternalMcpScopeInput;
  connection: ExternalMcpPublicConnection;
  egressEnabled: boolean;
  onStatusMessage: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState<
    "none" | "tools" | "activity" | "rotate" | "wordpress"
  >("none");
  const wordPressDrawerId = useId();
  const scopeKey = externalMcpScopeQueryKey(scope);
  const isDisconnected = connection.status === "disconnected";
  const isActive = connection.status === "active";
  const invalidateScope = () =>
    queryClient.invalidateQueries({ queryKey: scopeKey });

  const testMutation = useMutation({
    mutationFn: () =>
      testExternalMcpConnectionFn({
        data: { scope, connectionId: connection.id },
      }),
    onSuccess: (res) => {
      onStatusMessage(
        res.ok
          ? res.health.status === "ok"
            ? `${connection.name}: connected (${res.health.toolCount} tool(s)).`
            : `${connection.name}: health error (${res.health.errorCode ?? "unknown"}).`
          : `${connection.name}: ${res.error}`,
      );
      void invalidateScope();
    },
  });

  const refreshMutation = useMutation({
    mutationFn: () =>
      refreshExternalMcpCatalogFn({
        data: { scope, connectionId: connection.id },
      }),
    onSuccess: (res) => {
      onStatusMessage(
        res.ok
          ? `${connection.name}: catalog v${res.catalogVersion} refreshed (${res.toolCount} tool(s)).`
          : `${connection.name}: ${res.error}`,
      );
      void invalidateScope();
    },
  });

  const toggleMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      setExternalMcpConnectionEnabledFn({
        data: { scope, connectionId: connection.id, enabled },
      }),
    onSuccess: (res) => {
      onStatusMessage(
        res.ok
          ? `${connection.name}: ${res.connection.status}.`
          : `${connection.name}: ${res.error}`,
      );
      void invalidateScope();
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: () =>
      disconnectExternalMcpConnectionFn({
        data: { scope, connectionId: connection.id },
      }),
    onSuccess: (res) => {
      onStatusMessage(
        res.ok
          ? `${connection.name}: disconnected.`
          : `${connection.name}: ${res.error}`,
      );
      void invalidateScope();
    },
  });

  return (
    <article className="space-y-2 rounded border border-base-300 bg-base-100 p-3 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold" dir="auto">
              {connection.name}
            </span>
            {connection.kind === "wordpress" ? (
              <span className="badge badge-xs badge-outline">WordPress</span>
            ) : null}
            <span className="badge badge-xs badge-outline">
              {connection.status}
            </span>
            <span className="badge badge-xs badge-ghost">
              {connection.healthStatus}
              {connection.healthCode ? `: ${connection.healthCode}` : ""}
            </span>
            <span className="badge badge-xs badge-ghost">
              {connection.executionMode}
            </span>
          </div>
          <div className="truncate text-base-content/60" dir="ltr">
            {connection.endpointUrl}
          </div>
          <div className="text-base-content/60">
            {connection.authKind} · {connection.costClass} · config v
            {connection.configVersion} · catalog v{connection.catalogVersion}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            disabled={isDisconnected || testMutation.isPending}
            onClick={() => testMutation.mutate()}
          >
            Test
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs gap-1"
            disabled={
              isDisconnected || !egressEnabled || refreshMutation.isPending
            }
            onClick={() => refreshMutation.mutate()}
          >
            <RefreshCw className="size-3" />
            Refresh catalog
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs gap-1"
            disabled={
              isDisconnected ||
              (!isActive && !egressEnabled) ||
              toggleMutation.isPending
            }
            onClick={() => toggleMutation.mutate(!isActive)}
          >
            <Power className="size-3" />
            {isActive ? "Disable" : "Enable"}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs gap-1"
            aria-expanded={expanded === "tools"}
            onClick={() =>
              setExpanded((prev) => (prev === "tools" ? "none" : "tools"))
            }
          >
            Tools
            {expanded === "tools" ? (
              <ChevronUp className="size-3" />
            ) : (
              <ChevronDown className="size-3" />
            )}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            aria-expanded={expanded === "activity"}
            onClick={() =>
              setExpanded((prev) => (prev === "activity" ? "none" : "activity"))
            }
          >
            Activity
          </button>
          {connection.kind === "wordpress" ? (
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              aria-expanded={expanded === "wordpress"}
              aria-controls={
                expanded === "wordpress" ? wordPressDrawerId : undefined
              }
              onClick={() =>
                setExpanded((prev) =>
                  prev === "wordpress" ? "none" : "wordpress",
                )
              }
            >
              WordPress details
            </button>
          ) : null}
          {connection.authKind !== "none" && !isDisconnected ? (
            <button
              type="button"
              className="btn btn-ghost btn-xs gap-1"
              aria-expanded={expanded === "rotate"}
              onClick={() =>
                setExpanded((prev) => (prev === "rotate" ? "none" : "rotate"))
              }
            >
              <KeyRound className="size-3" />
              Rotate
            </button>
          ) : null}
          {!isDisconnected ? (
            <button
              type="button"
              className="btn btn-ghost btn-xs text-error gap-1"
              disabled={disconnectMutation.isPending}
              onClick={() => disconnectMutation.mutate()}
            >
              <Unplug className="size-3" />
              Disconnect
            </button>
          ) : null}
        </div>
      </div>

      {expanded === "wordpress" && connection.kind === "wordpress" ? (
        <SamWordPressDetailsDrawer
          id={wordPressDrawerId}
          scope={scope}
          connection={connection}
          canRead={egressEnabled && isActive}
        />
      ) : null}

      {expanded === "rotate" && connection.authKind !== "none" ? (
        <SamExternalMcpRotateDrawer
          scope={scope}
          connection={connection}
          onDone={() => setExpanded("none")}
          onStatusMessage={onStatusMessage}
        />
      ) : null}

      {expanded === "tools" ? (
        <SamExternalMcpToolsDrawer
          scope={scope}
          connection={connection}
          isDisconnected={isDisconnected}
          onStatusMessage={onStatusMessage}
        />
      ) : null}

      {expanded === "activity" ? (
        <SamExternalMcpActivityDrawer
          scope={scope}
          connectionId={connection.id}
        />
      ) : null}
    </article>
  );
}
