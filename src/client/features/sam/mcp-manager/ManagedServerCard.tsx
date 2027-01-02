/* eslint-disable max-lines -- keeps server action mutations and delete confirmation alert together */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  KeyRound,
  Pencil,
  Plug,
  Power,
  RefreshCw,
  Trash2,
  Unplug,
} from "lucide-react";
import { useId, useState } from "react";
import {
  deleteExternalMcpConnectionFn,
  disconnectExternalMcpConnectionFn,
  reconnectExternalMcpConnectionFn,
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
  deriveExternalMcpHealthState,
  type ExternalMcpDerivedState,
} from "@/shared/samExternalMcpImportExport";
import {
  SamExternalMcpActivityDrawer,
  SamExternalMcpRotateDrawer,
  SamExternalMcpToolsDrawer,
} from "../skills/SamExternalMcpConnectionPanels";
import { SamWordPressDetailsDrawer } from "../skills/SamWordPressDetailsDrawer";

const stateBadge: Record<ExternalMcpDerivedState, string> = {
  connected: "badge-success",
  configured: "badge-ghost",
  disabled: "badge-ghost",
  degraded: "badge-warning",
  unauthorized: "badge-error",
  unreachable: "badge-error",
  disconnected: "badge-outline",
};

export function ManagedServerCard({
  scope,
  connection,
  egressEnabled,
  initialExpanded,
  onEdit,
  onStatusMessage,
}: {
  scope: ExternalMcpScopeInput;
  connection: ExternalMcpPublicConnection;
  egressEnabled: boolean;
  initialExpanded: "none" | "wordpress";
  onEdit: () => void;
  onStatusMessage: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const scopeKey = externalMcpScopeQueryKey(scope);
  const wordPressDrawerId = useId();
  const [expanded, setExpanded] = useState<
    "none" | "tools" | "activity" | "rotate" | "wordpress"
  >(initialExpanded);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmName, setConfirmName] = useState("");

  const isDisconnected = connection.status === "disconnected";
  const isActive = connection.status === "active";
  const derivedState = deriveExternalMcpHealthState(connection, egressEnabled);
  const invalidate = () =>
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
      void invalidate();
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
      void invalidate();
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
      void invalidate();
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
      void invalidate();
    },
  });

  const reconnectMutation = useMutation({
    mutationFn: () =>
      reconnectExternalMcpConnectionFn({
        data: { scope, connectionId: connection.id },
      }),
    onSuccess: (res) => {
      onStatusMessage(
        res.ok
          ? `${connection.name}: reconnected (disabled until tested and rotated).`
          : `${connection.name}: ${res.error}`,
      );
      void invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () =>
      deleteExternalMcpConnectionFn({
        data: {
          scope,
          connectionId: connection.id,
          confirmName: confirmName.trim(),
        },
      }),
    onSuccess: (res) => {
      if (res.ok) {
        setConfirmDelete(false);
        setConfirmName("");
        onStatusMessage(`Deleted "${connection.name}" and its scoped records.`);
        void invalidate();
      } else {
        onStatusMessage(`Delete blocked: ${res.error}`);
      }
    },
  });

  const toggleDrawer = (next: "tools" | "activity" | "rotate" | "wordpress") =>
    setExpanded((prev) => (prev === next ? "none" : next));

  return (
    <article className="space-y-2 rounded-lg border border-base-300 bg-base-100 p-3 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold" dir="auto">
              {connection.name}
            </span>
            {connection.kind === "wordpress" ? (
              <span className="badge badge-xs badge-outline">WordPress</span>
            ) : null}
            <span className={`badge badge-xs ${stateBadge[derivedState]}`}>
              {derivedState}
            </span>
            <span className="badge badge-xs badge-ghost">
              {connection.executionMode}
            </span>
          </div>
          <div className="truncate text-base-content/65" dir="ltr">
            {connection.endpointUrl}
          </div>
          <div className="text-base-content/60">
            {connection.transport} · {connection.authKind} ·{" "}
            {connection.costClass} · config v{connection.configVersion} ·
            catalog v{connection.catalogVersion}
            {connection.lastSuccessAt
              ? ` · last sync ${connection.lastSuccessAt.slice(0, 19).replace("T", " ")}`
              : ""}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {!isDisconnected ? (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-xs gap-1"
                onClick={onEdit}
              >
                <Pencil className="size-3" />
                Edit
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                disabled={testMutation.isPending}
                onClick={() => testMutation.mutate()}
              >
                Test
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs gap-1"
                disabled={!egressEnabled || refreshMutation.isPending}
                onClick={() => refreshMutation.mutate()}
              >
                <RefreshCw className="size-3" />
                Refresh
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs gap-1"
                disabled={
                  (!isActive && !egressEnabled) || toggleMutation.isPending
                }
                onClick={() => toggleMutation.mutate(!isActive)}
              >
                <Power className="size-3" />
                {isActive ? "Disable" : "Enable"}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-outline btn-xs gap-1"
              disabled={reconnectMutation.isPending}
              onClick={() => reconnectMutation.mutate()}
            >
              <Plug className="size-3" />
              Reconnect
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => toggleDrawer("tools")}
          >
            Tools
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => toggleDrawer("activity")}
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
              onClick={() => toggleDrawer("wordpress")}
            >
              WordPress details
            </button>
          ) : null}
          {connection.authKind !== "none" && !isDisconnected ? (
            <button
              type="button"
              className="btn btn-ghost btn-xs gap-1"
              onClick={() => toggleDrawer("rotate")}
            >
              <KeyRound className="size-3" />
              Rotate
            </button>
          ) : null}
          {!isDisconnected ? (
            <button
              type="button"
              className="btn btn-ghost btn-xs gap-1 text-warning"
              disabled={disconnectMutation.isPending}
              onClick={() => disconnectMutation.mutate()}
            >
              <Unplug className="size-3" />
              Disconnect
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost btn-xs gap-1 text-error"
            onClick={() => setConfirmDelete((prev) => !prev)}
          >
            <Trash2 className="size-3" />
            Delete
          </button>
        </div>
      </div>

      {confirmDelete ? (
        <DeleteConfirmAlert
          name={connection.name}
          confirmName={confirmName}
          isPending={deleteMutation.isPending}
          onConfirmNameChange={setConfirmName}
          onConfirm={() => deleteMutation.mutate()}
          onCancel={() => {
            setConfirmDelete(false);
            setConfirmName("");
          }}
        />
      ) : null}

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

function DeleteConfirmAlert({
  name,
  confirmName,
  isPending,
  onConfirmNameChange,
  onConfirm,
  onCancel,
}: {
  name: string;
  confirmName: string;
  isPending: boolean;
  onConfirmNameChange: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      role="alert"
      className="space-y-2 rounded border border-error/40 bg-error/10 p-2.5"
    >
      <p>
        Permanently delete <strong>{name}</strong> and its scoped credentials,
        tools, grants, approvals, and activity? Type the exact name to confirm:
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label={`Confirm delete ${name}`}
          className="input input-xs input-bordered"
          placeholder={name}
          value={confirmName}
          onChange={(e) => onConfirmNameChange(e.target.value)}
        />
        <button
          type="button"
          className="btn btn-error btn-xs"
          disabled={confirmName.trim() !== name.trim() || isPending}
          onClick={onConfirm}
        >
          Confirm delete
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
