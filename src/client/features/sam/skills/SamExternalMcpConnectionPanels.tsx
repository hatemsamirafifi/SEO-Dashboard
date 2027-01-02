import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import {
  listExternalMcpActivityFn,
  listExternalMcpToolsFn,
  revokeExternalMcpCredentialsFn,
  rotateExternalMcpCredentialFn,
  setExternalMcpToolGrantFn,
} from "@/serverFunctions/samCapabilities";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpPublicConnection,
  type ExternalMcpPublicTool,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import {
  buildCredentialPayload,
  emptyCredentialDraft,
  SamExternalMcpCredentialFields,
} from "./SamExternalMcpCredentialFields";

export function SamExternalMcpRotateDrawer({
  scope,
  connection,
  onDone,
  onStatusMessage,
}: {
  scope: ExternalMcpScopeInput;
  connection: ExternalMcpPublicConnection;
  onDone: () => void;
  onStatusMessage: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const scopeKey = externalMcpScopeQueryKey(scope);
  const [rotateDraft, setRotateDraft] = useState(() =>
    emptyCredentialDraft(connection.authKind),
  );

  const rotateMutation = useMutation({
    mutationFn: () => {
      const credential = buildCredentialPayload({
        ...rotateDraft,
        authKind: connection.authKind,
        headerName: connection.headerName ?? rotateDraft.headerName,
      });
      if (!credential) {
        throw new Error("Enter the new credential before rotating.");
      }
      return rotateExternalMcpCredentialFn({
        data: { scope, connectionId: connection.id, credential },
      });
    },
    onSuccess: (res) => {
      if (res.ok) {
        setRotateDraft(emptyCredentialDraft(connection.authKind));
        onDone();
        onStatusMessage(
          `${connection.name}: credential rotated to v${res.version}.`,
        );
      } else {
        onStatusMessage(`${connection.name}: ${res.error}`);
      }
      void queryClient.invalidateQueries({ queryKey: scopeKey });
    },
    onError: (err) =>
      onStatusMessage(
        err instanceof Error ? err.message : "Failed to rotate credential.",
      ),
  });

  const revokeMutation = useMutation({
    mutationFn: () =>
      revokeExternalMcpCredentialsFn({
        data: { scope, connectionId: connection.id },
      }),
    onSuccess: (res) => {
      onStatusMessage(
        res.ok
          ? `${connection.name}: active credentials revoked.`
          : `${connection.name}: ${res.error}`,
      );
      void queryClient.invalidateQueries({ queryKey: scopeKey });
    },
  });

  return (
    <div className="space-y-2 rounded border border-base-300 bg-base-200/40 p-2.5">
      <div className="grid gap-2 md:grid-cols-2">
        <SamExternalMcpCredentialFields
          idPrefix={`rotate-${connection.id}`}
          draft={{
            ...rotateDraft,
            authKind: connection.authKind,
            headerName: connection.headerName ?? rotateDraft.headerName,
          }}
          onChange={setRotateDraft}
          showAuthSelector={false}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-primary btn-xs"
          disabled={rotateMutation.isPending}
          onClick={() => rotateMutation.mutate()}
        >
          Save new credential
        </button>
        <button
          type="button"
          className="btn btn-outline btn-error btn-xs"
          disabled={revokeMutation.isPending}
          onClick={() => revokeMutation.mutate()}
        >
          Revoke stored credentials
        </button>
      </div>
    </div>
  );
}

export function SamExternalMcpToolsDrawer({
  scope,
  connection,
  isDisconnected,
  onStatusMessage,
}: {
  scope: ExternalMcpScopeInput;
  connection: ExternalMcpPublicConnection;
  isDisconnected: boolean;
  onStatusMessage: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const scopeKey = externalMcpScopeQueryKey(scope);
  const toolsQuery = useQuery({
    queryKey: [...scopeKey, "tools", connection.id],
    queryFn: () =>
      listExternalMcpToolsFn({ data: { scope, connectionId: connection.id } }),
  });

  const grantMutation = useMutation({
    mutationFn: (input: {
      tool: ExternalMcpPublicTool;
      effect: "allow_read" | "allow_write_with_approval" | "deny";
    }) =>
      setExternalMcpToolGrantFn({
        data: {
          scope,
          connectionId: connection.id,
          toolId: input.tool.id,
          effect: input.effect,
          schemaFingerprint: input.tool.schemaFingerprint,
        },
      }),
    onSuccess: (res) => {
      onStatusMessage(
        res.ok
          ? `${connection.name}: updated tool grant (${res.grantEffect}).`
          : `${connection.name}: ${res.error}`,
      );
      void queryClient.invalidateQueries({
        queryKey: [...scopeKey, "tools", connection.id],
      });
    },
  });

  const tools = toolsQuery.data?.ok ? toolsQuery.data.tools : [];
  return (
    <div className="space-y-2 rounded border border-base-300 bg-base-200/40 p-2.5">
      <div className="flex items-center gap-1.5 text-base-content/70">
        <ShieldAlert className="size-3.5" />
        <span>
          Default-deny review. Read tools require explicit grants; allowlisted
          WordPress draft-write tools on <code>/openseo-mcp/v1/write</code>{" "}
          require both Approval Mode and per-action human approval. Publishing,
          scheduling, admin, and wrapper tools stay blocked.
        </span>
      </div>
      {toolsQuery.isLoading ? (
        <p className="text-base-content/60">Loading discovered tools…</p>
      ) : tools.length === 0 ? (
        <p className="text-base-content/60">
          No tools discovered for this catalog version yet.
        </p>
      ) : (
        <div className="space-y-1.5">
          {tools.map((tool) => {
            const grantedRead =
              tool.grantEffect === "allow_read" && tool.grantMatchesSchema;
            const grantedWrite =
              tool.grantEffect === "allow_write_with_approval" &&
              tool.grantMatchesSchema;
            const granted = grantedRead || grantedWrite;
            return (
              <div
                key={tool.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded border border-base-300 bg-base-100 p-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <code className="font-mono text-[11px]" dir="ltr">
                      {tool.remoteName}
                    </code>
                    <span className="badge badge-xs badge-ghost">
                      {tool.sideEffectHint}
                    </span>
                    <span
                      className={`badge badge-xs ${granted ? "badge-success" : "badge-warning"}`}
                    >
                      {grantedRead
                        ? "allow_read"
                        : grantedWrite
                          ? "allow_write_with_approval"
                          : "ungranted"}
                    </span>
                  </div>
                  <p className="text-base-content/70">{tool.description}</p>
                  <div className="text-[11px] text-base-content/50" dir="ltr">
                    schema {tool.schemaFingerprint.slice(0, 12)} · alias{" "}
                    {tool.modelAlias}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    disabled={
                      isDisconnected ||
                      !tool.isReadEligible ||
                      grantedRead ||
                      grantMutation.isPending
                    }
                    title={
                      tool.isReadEligible
                        ? "Grant read-only access for this schema version"
                        : "Blocked by read-only policy"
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
                      title="Grant draft-write capability requiring per-action human approval"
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
            );
          })}
        </div>
      )}
    </div>
  );
}

export function SamExternalMcpActivityDrawer({
  scope,
  connectionId,
}: {
  scope: ExternalMcpScopeInput;
  connectionId: string;
}) {
  const scopeKey = externalMcpScopeQueryKey(scope);
  const activityQuery = useQuery({
    queryKey: [...scopeKey, "activity", connectionId],
    queryFn: () =>
      listExternalMcpActivityFn({
        data: { scope, connectionId, limit: 20 },
      }),
  });
  const activity = activityQuery.data?.ok ? activityQuery.data.activity : [];

  return (
    <div className="space-y-1 rounded border border-base-300 bg-base-200/40 p-2.5">
      {activityQuery.isLoading ? (
        <p className="text-base-content/60">Loading activity…</p>
      ) : activity.length === 0 ? (
        <p className="text-base-content/60">No recorded operations yet.</p>
      ) : (
        activity.map((event) => (
          <div
            key={event.id}
            className="flex flex-wrap items-center justify-between gap-2 border-b border-base-300/60 pb-1 last:border-b-0 last:pb-0"
          >
            <span className="font-mono text-[11px]" dir="ltr">
              {event.eventType}
              {event.statusCode ? ` · ${event.statusCode}` : ""}
              {event.errorCode ? ` · ${event.errorCode}` : ""}
            </span>
            <span className="text-[11px] text-base-content/60" dir="ltr">
              {event.durationMs !== null ? `${event.durationMs}ms · ` : ""}
              {event.createdAt}
            </span>
          </div>
        ))
      )}
    </div>
  );
}
