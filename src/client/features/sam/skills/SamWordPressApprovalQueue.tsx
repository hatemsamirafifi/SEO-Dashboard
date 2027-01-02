import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Play, RefreshCw, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import {
  approveWordPressProposalFn,
  cancelWordPressProposalFn,
  executeWordPressProposalFn,
  listWordPressProposalsFn,
  reconcileWordPressProposalFn,
  rejectWordPressProposalFn,
} from "@/serverFunctions/samCapabilities";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpPublicConnection,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import type { WordPressPublicApproval } from "@/shared/samWordPressWriteInputs";
import { SamWordPressApprovalDiff } from "./SamWordPressApprovalDiff";
import { SamWordPressProposalForm } from "./SamWordPressProposalForm";

const statusBadge: Record<WordPressPublicApproval["status"], string> = {
  pending: "badge-warning",
  approved: "badge-info",
  rejected: "badge-ghost",
  expired: "badge-ghost",
  cancelled: "badge-ghost",
  stale: "badge-error",
  consumed: "badge-success",
  proposal_only: "badge-outline",
};

export function SamWordPressApprovalQueue({
  scope,
  connection,
  canExecute,
}: {
  scope: ExternalMcpScopeInput;
  connection: ExternalMcpPublicConnection;
  canExecute: boolean;
}) {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const ref = { scope, connectionId: connection.id };
  const queryKey = [
    ...externalMcpScopeQueryKey(scope),
    "wordpress-proposals",
    connection.id,
  ];

  const proposalsQuery = useQuery({
    queryKey,
    queryFn: () => listWordPressProposalsFn({ data: ref }),
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey });

  const approveMutation = useMutation({
    mutationFn: (approval: WordPressPublicApproval) =>
      approveWordPressProposalFn({
        data: {
          ...ref,
          approvalId: approval.id,
          expectedPayloadHash: approval.payloadHash,
        },
      }),
    onSuccess: (res) => {
      setStatusMessage(
        res.ok
          ? "Proposal approved. You may now execute this draft operation once."
          : `Approval blocked: ${res.error}`,
      );
      void invalidate();
    },
  });

  const executeMutation = useMutation({
    mutationFn: (approvalId: string) =>
      executeWordPressProposalFn({ data: { ...ref, approvalId } }),
    onSuccess: (res) => {
      setStatusMessage(
        res.ok
          ? res.approval?.executionState === "succeeded"
            ? `Draft verified on WordPress (object #${res.approval.remoteObjectId}).`
            : `Execution ended with state: ${res.approval?.executionState ?? "unknown"}. Reconcile before retrying.`
          : `Execution blocked: ${res.error}`,
      );
      void invalidate();
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (approvalId: string) =>
      rejectWordPressProposalFn({ data: { ...ref, approvalId } }),
    onSuccess: (res) => {
      setStatusMessage(
        res.ok ? "Proposal rejected." : `Reject failed: ${res.error}`,
      );
      void invalidate();
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (approvalId: string) =>
      cancelWordPressProposalFn({ data: { ...ref, approvalId } }),
    onSuccess: (res) => {
      setStatusMessage(
        res.ok ? "Proposal cancelled." : `Cancel failed: ${res.error}`,
      );
      void invalidate();
    },
  });

  const reconcileMutation = useMutation({
    mutationFn: (approvalId: string) =>
      reconcileWordPressProposalFn({ data: { ...ref, approvalId } }),
    onSuccess: (res) => {
      setStatusMessage(
        res.ok
          ? `Reconciliation state: ${res.approval?.executionState ?? "unknown"}.`
          : `Reconciliation failed: ${res.error}`,
      );
      void invalidate();
    },
  });

  const proposals = proposalsQuery.data?.ok
    ? proposalsQuery.data.proposals
    : [];
  const busy =
    approveMutation.isPending ||
    executeMutation.isPending ||
    rejectMutation.isPending ||
    cancelMutation.isPending ||
    reconcileMutation.isPending;

  return (
    <section
      aria-label="Draft change proposals and approvals"
      className="space-y-2 border-t border-base-300 pt-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold">
          <ShieldAlert className="size-3.5 text-warning" />
          <span>Approval Queue (Draft-only · Publishing disabled)</span>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-xs gap-1"
          onClick={() => void invalidate()}
        >
          <RefreshCw className="size-3" />
          Refresh
        </button>
      </div>

      {statusMessage ? (
        <div role="status" className="alert alert-info py-1.5 text-xs">
          <span>{statusMessage}</span>
        </div>
      ) : null}

      <SamWordPressProposalForm
        scope={scope}
        connectionId={connection.id}
        onCreated={() => void invalidate()}
        onStatusMessage={setStatusMessage}
      />

      {proposalsQuery.data?.ok === false ? (
        <p role="alert" className="text-error">
          {proposalsQuery.data.error}
        </p>
      ) : null}

      {proposalsQuery.isLoading ? (
        <p className="text-base-content/60">Loading proposals…</p>
      ) : proposals.length === 0 ? (
        <p className="text-base-content/60">
          No draft proposals recorded for this site yet.
        </p>
      ) : (
        <div className="space-y-2">
          {proposals.map((approval) => {
            const isExpanded = selectedId === approval.id;
            const canApprove =
              approval.status === "pending" &&
              approval.executionPolicy === "approval_required";
            const canRun =
              canExecute &&
              approval.status === "approved" &&
              approval.executionState === "approved" &&
              approval.executionPolicy === "approval_required";
            const canReconcile =
              canExecute &&
              (approval.executionState === "outcome_unknown" ||
                approval.executionState === "dispatching");
            const canReject =
              approval.status === "pending" ||
              approval.status === "proposal_only";
            const canCancel =
              approval.status === "pending" || approval.status === "approved";

            return (
              <article
                key={approval.id}
                className="space-y-2 rounded border border-base-300 bg-base-100 p-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium" dir="auto">
                        {approval.diff.summary}
                      </span>
                      <span
                        className={`badge badge-xs ${statusBadge[approval.status]}`}
                      >
                        {approval.status}
                      </span>
                      <span className="badge badge-xs badge-ghost">
                        {approval.executionState}
                      </span>
                      {approval.riskLevel === "high" ? (
                        <span className="badge badge-xs badge-error">
                          High risk
                        </span>
                      ) : null}
                    </div>
                    <div className="text-[11px] text-base-content/60" dir="ltr">
                      {approval.abilitySlug} · key{" "}
                      {approval.idempotencyKey.slice(0, 14)}…
                      {approval.errorCode ? ` · ${approval.errorCode}` : ""}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setSelectedId((prev) =>
                          prev === approval.id ? null : approval.id,
                        )
                      }
                    >
                      {isExpanded ? "Hide diff" : "Review diff"}
                    </button>
                    {canApprove ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-xs gap-1"
                        disabled={busy}
                        onClick={() => approveMutation.mutate(approval)}
                      >
                        <Check className="size-3" />
                        Approve
                      </button>
                    ) : null}
                    {canRun ? (
                      <button
                        type="button"
                        className="btn btn-success btn-xs gap-1"
                        disabled={busy}
                        onClick={() => executeMutation.mutate(approval.id)}
                      >
                        <Play className="size-3" />
                        Execute draft
                      </button>
                    ) : null}
                    {canReconcile ? (
                      <button
                        type="button"
                        className="btn btn-warning btn-xs gap-1"
                        disabled={busy}
                        onClick={() => reconcileMutation.mutate(approval.id)}
                      >
                        <RefreshCw className="size-3" />
                        Reconcile
                      </button>
                    ) : null}
                    {canReject ? (
                      <button
                        type="button"
                        className="btn btn-outline btn-xs gap-1"
                        disabled={busy}
                        onClick={() => rejectMutation.mutate(approval.id)}
                      >
                        <X className="size-3" />
                        Reject
                      </button>
                    ) : null}
                    {canCancel ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs text-error"
                        disabled={busy}
                        onClick={() => cancelMutation.mutate(approval.id)}
                      >
                        Cancel
                      </button>
                    ) : null}
                  </div>
                </div>

                {isExpanded ? (
                  <SamWordPressApprovalDiff approval={approval} />
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
