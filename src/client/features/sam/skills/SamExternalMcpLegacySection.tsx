import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive } from "lucide-react";
import { useState } from "react";
import {
  discardExternalMcpLegacyQuarantineFn,
  listExternalMcpLegacyQuarantineFn,
  promoteExternalMcpLegacyQuarantineFn,
} from "@/serverFunctions/samCapabilities";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpPublicLegacyEntry,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import {
  buildCredentialPayload,
  emptyCredentialDraft,
  SamExternalMcpCredentialFields,
} from "./SamExternalMcpCredentialFields";

export function SamExternalMcpLegacySection({
  scope,
  egressEnabled,
  onStatusMessage,
}: {
  scope: ExternalMcpScopeInput;
  egressEnabled: boolean;
  onStatusMessage: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [credentialDraft, setCredentialDraft] = useState(() =>
    emptyCredentialDraft("none"),
  );
  const [requireValidation, setRequireValidation] = useState(true);
  const scopeKey = externalMcpScopeQueryKey(scope);

  const quarantineQuery = useQuery({
    queryKey: ["sam", "external-mcp", "legacy-quarantine"],
    queryFn: () => listExternalMcpLegacyQuarantineFn(),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({
      queryKey: ["sam", "external-mcp", "legacy-quarantine"],
    });
    void queryClient.invalidateQueries({ queryKey: scopeKey });
  };

  const promoteMutation = useMutation({
    mutationFn: (entry: ExternalMcpPublicLegacyEntry) =>
      promoteExternalMcpLegacyQuarantineFn({
        data: {
          quarantineId: entry.id,
          scope,
          credential: buildCredentialPayload({
            ...credentialDraft,
            authKind: entry.authKind,
            headerName: entry.headerName ?? credentialDraft.headerName,
          }),
          requireValidation,
        },
      }),
    onSuccess: (res) => {
      if (res.ok) {
        setSelectedId(null);
        setCredentialDraft(emptyCredentialDraft("none"));
        onStatusMessage("Quarantined connection rebound to this scope.");
      } else {
        onStatusMessage(`Rebind blocked: ${res.error}`);
      }
      refresh();
    },
  });

  const discardMutation = useMutation({
    mutationFn: (quarantineId: string) =>
      discardExternalMcpLegacyQuarantineFn({ data: { quarantineId } }),
    onSuccess: (res) => {
      onStatusMessage(
        res.ok
          ? "Quarantined legacy entry discarded."
          : `Discard failed: ${res.error}`,
      );
      refresh();
    },
  });

  const entries = quarantineQuery.data?.ok
    ? quarantineQuery.data.entries.filter(
        (entry) => entry.importStatus === "quarantined",
      )
    : [];
  if (entries.length === 0) return null;

  return (
    <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs">
      <div className="flex items-center gap-1.5 font-semibold">
        <Archive className="size-3.5 text-warning" />
        <span>Legacy Quarantined Connections</span>
      </div>
      <p className="text-base-content/70">
        Legacy organization-scoped KV entries stay disabled and unassigned until
        an admin explicitly rebinds them to one project or standalone owner.
      </p>
      <div className="space-y-2">
        {entries.map((entry) => (
          <div
            key={entry.id}
            className="space-y-2 rounded border border-base-300 bg-base-100 p-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium">{entry.name}</div>
                <div className="truncate text-base-content/60" dir="ltr">
                  {entry.endpointUrl} · {entry.authKind} · credential:{" "}
                  {entry.credentialStatus}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className="btn btn-outline btn-xs"
                  onClick={() => {
                    setSelectedId((prev) =>
                      prev === entry.id ? null : entry.id,
                    );
                    setCredentialDraft(emptyCredentialDraft(entry.authKind));
                  }}
                >
                  Rebind here
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs text-error"
                  disabled={discardMutation.isPending}
                  onClick={() => discardMutation.mutate(entry.id)}
                >
                  Discard
                </button>
              </div>
            </div>

            {selectedId === entry.id ? (
              <div className="space-y-2 border-t border-base-300 pt-2">
                {entry.authKind !== "none" ? (
                  <div className="grid gap-2 md:grid-cols-2">
                    <SamExternalMcpCredentialFields
                      idPrefix={`rebind-${entry.id}`}
                      draft={{
                        ...credentialDraft,
                        authKind: entry.authKind,
                        headerName:
                          entry.headerName ?? credentialDraft.headerName,
                      }}
                      onChange={setCredentialDraft}
                      showAuthSelector={false}
                    />
                  </div>
                ) : null}
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-xs"
                    checked={requireValidation}
                    onChange={(e) => setRequireValidation(e.target.checked)}
                  />
                  <span>Validate endpoint via probe before rebinding</span>
                </label>
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  disabled={
                    promoteMutation.isPending ||
                    (requireValidation && !egressEnabled)
                  }
                  onClick={() => promoteMutation.mutate(entry)}
                >
                  Confirm rebind to{" "}
                  {scope.kind === "project"
                    ? "this project"
                    : "my standalone SAM"}
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
