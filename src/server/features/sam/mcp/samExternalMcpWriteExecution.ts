/* eslint-disable max-lines -- keeps the 14-step approved-write execution and reconciliation helpers together */
import { getSamTraceBus } from "../samTraceBus";
import type {
  SamExternalMcpApprovalRepository,
  SamMcpApprovalRow,
} from "./SamExternalMcpApprovalRepository";
import type {
  SamExternalMcpRepository,
  ExternalMcpConnection,
  ExternalMcpTool,
} from "./SamExternalMcpRepository";
import type {
  ExternalMcpApprovedWriteIntent,
  ExternalMcpInvocationResult,
  ExternalMcpReconcileIntent,
} from "./SamExternalMcpExecutionService";
import {
  ExternalMcpClientError,
  type ExternalMcpTransportAdapter,
} from "./samExternalMcpClient";
import {
  externalMcpGrantMatches,
  externalMcpWriteGrantMatches,
  frameExternalMcpResult,
  getExternalMcpConnectionAuth,
  isUsableExternalMcpConnection,
  requireExternalMcpNotAborted,
  takeExternalMcpConnectionSlot,
  toExternalMcpTransportConfig,
} from "./samExternalMcpConnectionAccess";
import { withExternalMcpAbort } from "./samExternalMcpEgress";
import {
  isExternalMcpDispatchWrapper,
  isOpenSeoWordPressMutatingTool,
  isOpenSeoWordPressWriteServerReadHelper,
} from "./samExternalMcpReadPolicy";
import {
  compileAndValidateToolInput,
  computeSchemaFingerprint,
} from "./samExternalMcpSchemaValidator";
import type { SamWordPressRepository } from "../wordpress/SamWordPressRepository";
import {
  matchesWordPressReadAbility,
  OPENSEO_WP_WRITE_ABILITIES,
} from "../wordpress/samWordPressAbilities";
import { normalizeExternalMcpWordPressPayload } from "../wordpress/samWordPressContracts";
import {
  wpDraftMutationOutputSchema,
  wpGetMutationReceiptOutputSchema,
} from "../wordpress/samWordPressWriteContracts";

export type WriteExecutorDeps = {
  repo: SamExternalMcpRepository;
  approvals: SamExternalMcpApprovalRepository;
  snapshots: SamWordPressRepository;
  transport: ExternalMcpTransportAdapter;
  egressEnabled: () => Promise<boolean>;
  invokeRead: (intent: {
    scope: ExternalMcpReconcileIntent["scope"];
    connectionId: string;
    actorUserId: string;
    entryPoint: "direct_api";
    toolId: string;
    args: unknown;
    signal?: AbortSignal;
  }) => Promise<ExternalMcpInvocationResult>;
};

async function markStaleAndThrow(
  deps: WriteExecutorDeps,
  intent: ExternalMcpApprovedWriteIntent,
  approvalId: string,
  reason: string,
): Promise<never> {
  await deps.approvals.markApprovalStale({
    scope: intent.scope,
    connectionId: intent.connectionId,
    approvalId,
    actorUserId: intent.actorUserId,
    reason,
    now: new Date().toISOString(),
  });
  throw new ExternalMcpClientError("APPROVAL_STALE");
}

async function authorizeWriteTarget(
  deps: WriteExecutorDeps,
  intent: ExternalMcpApprovedWriteIntent,
): Promise<{
  connection: ExternalMcpConnection;
  approval: SamMcpApprovalRow;
  selected: ExternalMcpTool;
  grantId: string;
  headers: Record<string, string>;
  credentialVersion: number;
  validatedArgs: unknown;
}> {
  if (!(await deps.egressEnabled()))
    throw new ExternalMcpClientError("EGRESS_BLOCKED");
  requireExternalMcpNotAborted(intent.signal);
  await deps.repo.assertAuthorizedScope(intent.scope, intent.actorUserId);

  const connection = await deps.repo.getConnectionForScope(
    intent.scope,
    intent.connectionId,
  );
  if (
    !connection ||
    connection.status !== "active" ||
    connection.disabledAt !== null ||
    connection.executionMode !== "approval_required"
  ) {
    throw new ExternalMcpClientError("PERMISSION_DENIED");
  }

  const nowIso = new Date().toISOString();
  await deps.approvals.expireDueApprovals({
    scope: intent.scope,
    connectionId: intent.connectionId,
    now: nowIso,
  });
  const approval = await deps.approvals.getApprovalForScope(
    intent.scope,
    intent.connectionId,
    intent.approvalId,
  );
  if (!approval || approval.executionPolicy !== "approval_required") {
    throw new ExternalMcpClientError("PERMISSION_DENIED");
  }
  if (
    approval.status !== "approved" ||
    approval.executionState !== "approved" ||
    approval.expiresAt <= nowIso
  ) {
    throw new ExternalMcpClientError("APPROVAL_STALE");
  }

  const snapshot = await deps.snapshots.getSiteSnapshotForScope(
    intent.scope,
    intent.connectionId,
    intent.actorUserId,
  );
  if (
    !snapshot ||
    snapshot.site.siteIdentityHash !== approval.siteIdentityHash
  ) {
    await markStaleAndThrow(
      deps,
      intent,
      approval.id,
      "Verified WordPress site identity changed.",
    );
  }

  const { headers, credentialVersion } = await getExternalMcpConnectionAuth(
    deps.repo,
    intent,
    connection,
  );
  if (
    credentialVersion === null ||
    credentialVersion !== approval.credentialVersion
  ) {
    return markStaleAndThrow(
      deps,
      intent,
      approval.id,
      "Connection credentials changed after approval.",
    );
  }

  const [catalog, grants] = await Promise.all([
    deps.repo.listCatalog(intent),
    deps.repo.listActiveToolGrants(intent),
  ]);
  const selected = catalog.find(
    (item) =>
      item.id === approval.toolId &&
      item.retiredAt === null &&
      item.catalogVersion === connection.catalogVersion &&
      item.catalogVersion === approval.catalogVersion,
  );
  if (!selected || !isOpenSeoWordPressMutatingTool(selected, connection)) {
    return markStaleAndThrow(
      deps,
      intent,
      approval.id,
      "Approved tool is unavailable or catalog changed.",
    );
  }
  const grant = grants.find((item) =>
    externalMcpWriteGrantMatches(selected, item),
  );
  if (!grant || selected.schemaFingerprint !== approval.schemaFingerprint) {
    return markStaleAndThrow(
      deps,
      intent,
      approval.id,
      "Tool grant was revoked or tool schema changed.",
    );
  }

  const args: unknown = JSON.parse(approval.canonicalArgsJson);
  if ((await computeSchemaFingerprint(args)) !== approval.payloadHash) {
    throw new ExternalMcpClientError("APPROVAL_STALE");
  }
  const validated = compileAndValidateToolInput(
    JSON.parse(selected.inputSchemaJson),
    args,
  );
  if (!validated.valid) throw new ExternalMcpClientError(validated.errorCode);
  if (
    isExternalMcpDispatchWrapper(selected.remoteName) ||
    /"(?:__proto__|prototype|constructor)"\s*:/.test(
      JSON.stringify(validated.data),
    )
  ) {
    throw new ExternalMcpClientError("PERMISSION_DENIED");
  }
  requireExternalMcpNotAborted(intent.signal);

  return {
    connection,
    approval,
    selected,
    grantId: grant.id,
    headers,
    credentialVersion,
    validatedArgs: validated.data,
  };
}

export async function runApprovedWrite(
  deps: WriteExecutorDeps,
  intent: ExternalMcpApprovedWriteIntent,
): Promise<ExternalMcpInvocationResult> {
  const started = Date.now();
  const trace = getSamTraceBus();
  const turnId = trace.currentTurnId();
  const opId = crypto.randomUUID();
  let alias: string | undefined;
  let dispatched = false;
  let claimed: SamMcpApprovalRow | null = null;
  let result: ExternalMcpInvocationResult;

  try {
    const auth = await authorizeWriteTarget(deps, intent);
    alias = auth.selected.modelAlias;
    const nowIso = new Date().toISOString();
    claimed = await deps.approvals.claimApprovedForDispatch({
      scope: intent.scope,
      connectionId: intent.connectionId,
      approvalId: auth.approval.id,
      actorUserId: intent.actorUserId,
      operationId: opId,
      expectedCredentialVersion: auth.credentialVersion,
      expectedCatalogVersion: auth.connection.catalogVersion,
      expectedSchemaFingerprint: auth.selected.schemaFingerprint,
      expectedPayloadHash: auth.approval.payloadHash,
      expectedSiteIdentityHash: auth.approval.siteIdentityHash,
      now: nowIso,
    });
    if (!claimed) throw new ExternalMcpClientError("APPROVAL_STALE");

    const opRecorded = await deps.repo.recordOperation({
      ...intent,
      dispatchGuard: {
        configVersion: auth.connection.configVersion,
        catalogVersion: auth.selected.catalogVersion,
        grantId: auth.grantId,
        schemaFingerprint: auth.selected.schemaFingerprint,
        grantEffect: "allow_write_with_approval",
      },
      operation: {
        id: opId,
        idempotencyKey: auth.approval.idempotencyKey,
        operationKind: "write_approved",
        status: "dispatching",
        argumentHash: auth.approval.payloadHash,
        actorUserId: intent.actorUserId,
        sessionRef: intent.sessionRef,
        toolId: auth.selected.id,
        remoteToolName: auth.selected.remoteName,
        abilitySlug: auth.approval.abilitySlug,
        catalogVersion: auth.selected.catalogVersion,
        credentialVersion: auth.credentialVersion,
        createdAt: nowIso,
      },
    });
    if (!opRecorded) {
      await deps.approvals.transitionExecutionOutcome({
        scope: intent.scope,
        connectionId: intent.connectionId,
        approvalId: auth.approval.id,
        actorUserId: intent.actorUserId,
        fromStates: ["dispatching"],
        toState: "cancelled_before_dispatch",
        eventType: "cancelled_guard_mismatch",
        errorCode: "PERMISSION_DENIED",
        now: new Date().toISOString(),
      });
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }

    const timeout = AbortSignal.timeout(auth.connection.maxTimeoutMs);
    const signal = intent.signal
      ? AbortSignal.any([timeout, intent.signal])
      : timeout;
    const release = takeExternalMcpConnectionSlot(auth.connection);
    let raw: unknown;
    try {
      requireExternalMcpNotAborted(signal);
      if (!(await deps.egressEnabled()))
        throw new ExternalMcpClientError("EGRESS_BLOCKED");
      dispatched = true;
      raw = await withExternalMcpAbort(
        deps.transport.callTool(
          toExternalMcpTransportConfig(auth.connection),
          auth.headers,
          auth.selected.remoteName,
          auth.validatedArgs,
          signal,
          "write",
        ),
        signal,
      );
    } finally {
      release();
    }

    const framed = frameExternalMcpResult(
      auth.selected.outputSchemaJson,
      raw,
      auth.headers,
      true,
    );
    if (!framed.ok) throw new ExternalMcpClientError(framed.errorCode);
    const parsed = wpDraftMutationOutputSchema.safeParse(
      normalizeExternalMcpWordPressPayload(framed.data),
    );
    if (
      !parsed.success ||
      parsed.data.status !== "draft" ||
      !parsed.data.readback_verified
    ) {
      await deps.approvals.transitionExecutionOutcome({
        scope: intent.scope,
        connectionId: intent.connectionId,
        approvalId: auth.approval.id,
        actorUserId: intent.actorUserId,
        fromStates: ["dispatching"],
        toState: "outcome_unknown",
        eventType: "readback_mismatch",
        verificationStatus: "mismatch",
        errorCode: "EXECUTION_UNCERTAIN",
        note: "Write response failed readback verification; reconcile before retrying.",
        now: new Date().toISOString(),
      });
      await deps.repo.finishOperation({
        ...intent,
        operationId: opId,
        status: "outcome_unknown",
        errorCode: "EXECUTION_UNCERTAIN",
        durationMs: Date.now() - started,
        now: new Date().toISOString(),
      });
      throw new ExternalMcpClientError("EXECUTION_UNCERTAIN");
    }

    const finishIso = new Date().toISOString();
    await deps.approvals.transitionExecutionOutcome({
      scope: intent.scope,
      connectionId: intent.connectionId,
      approvalId: auth.approval.id,
      actorUserId: intent.actorUserId,
      fromStates: ["dispatching"],
      toState: "succeeded",
      eventType: "verified_succeeded",
      remoteObjectId: parsed.data.post_id,
      remoteReceiptId: parsed.data.receipt?.receipt_id ?? null,
      afterConcurrencyToken: parsed.data.after_concurrency_token,
      verificationStatus: "verified",
      now: finishIso,
    });
    await deps.repo.finishOperation({
      ...intent,
      operationId: opId,
      status: "ok",
      durationMs: Date.now() - started,
      now: finishIso,
    });
    result = framed;
  } catch (error) {
    const code =
      error instanceof ExternalMcpClientError
        ? error.code
        : dispatched
          ? "EXECUTION_UNCERTAIN"
          : "SERVER_UNAVAILABLE";
    if (claimed && dispatched) {
      const uncertain =
        code === "EXECUTION_UNCERTAIN" ||
        code === "TOOL_TIMEOUT" ||
        code === "SERVER_UNAVAILABLE";
      const nextState = uncertain ? "outcome_unknown" : "failed";
      await deps.approvals.transitionExecutionOutcome({
        scope: intent.scope,
        connectionId: intent.connectionId,
        approvalId: claimed.id,
        actorUserId: intent.actorUserId,
        fromStates: ["dispatching"],
        toState: nextState,
        eventType: uncertain ? "outcome_unknown" : "dispatch_failed",
        verificationStatus: uncertain ? "unavailable" : "mismatch",
        errorCode: code,
        now: new Date().toISOString(),
      });
      await deps.repo
        .finishOperation({
          ...intent,
          operationId: opId,
          status: nextState,
          errorCode: code,
          durationMs: Date.now() - started,
          now: new Date().toISOString(),
        })
        .catch(() => undefined);
    }
    result = { ok: false, errorCode: code };
  }

  if (turnId && trace.currentTurnId() === turnId) {
    trace.push({
      event: "tool_completed",
      provider: "external_mcp",
      toolName: alias,
      durationMs: Date.now() - started,
      blocked: !result.ok && !dispatched,
      errorCode: result.ok ? undefined : result.errorCode,
      metadata: {
        entryPoint: intent.entryPoint,
        dispatched,
        ok: result.ok,
        approvalId: intent.approvalId,
      },
    });
  }
  return result;
}

export async function runWriteReconciliation(
  deps: WriteExecutorDeps,
  intent: ExternalMcpReconcileIntent,
): Promise<ExternalMcpInvocationResult> {
  if (!(await deps.egressEnabled()))
    return { ok: false, errorCode: "EGRESS_BLOCKED" };
  await deps.repo.assertAuthorizedScope(intent.scope, intent.actorUserId);
  const connection = await deps.repo.getConnectionForScope(
    intent.scope,
    intent.connectionId,
  );
  if (!connection || !isUsableExternalMcpConnection(connection)) {
    return { ok: false, errorCode: "PERMISSION_DENIED" };
  }
  const approval = await deps.approvals.getApprovalForScope(
    intent.scope,
    intent.connectionId,
    intent.approvalId,
  );
  if (
    !approval ||
    !["outcome_unknown", "dispatching"].includes(approval.executionState)
  ) {
    return { ok: false, errorCode: "APPROVAL_STALE" };
  }

  const [catalog, grants] = await Promise.all([
    deps.repo.listCatalog(intent),
    deps.repo.listActiveToolGrants(intent),
  ]);
  const receiptTool = catalog.find(
    (item) =>
      matchesWordPressReadAbility(
        item,
        OPENSEO_WP_WRITE_ABILITIES.getMutationReceipt,
      ) && isOpenSeoWordPressWriteServerReadHelper(item, connection),
  );
  if (
    !receiptTool ||
    !grants.some((g) => externalMcpGrantMatches(receiptTool, g))
  ) {
    return { ok: false, errorCode: "PERMISSION_DENIED" };
  }

  await deps.approvals.transitionExecutionOutcome({
    scope: intent.scope,
    connectionId: intent.connectionId,
    approvalId: approval.id,
    actorUserId: intent.actorUserId,
    fromStates: ["outcome_unknown", "dispatching"],
    toState: "reconciling",
    eventType: "reconciliation_started",
    now: new Date().toISOString(),
  });

  const lookup = await deps.invokeRead({
    scope: intent.scope,
    connectionId: intent.connectionId,
    actorUserId: intent.actorUserId,
    entryPoint: "direct_api",
    toolId: receiptTool.id,
    args: { idempotency_key: approval.idempotencyKey },
    signal: intent.signal,
  });
  const nowIso = new Date().toISOString();
  if (!lookup.ok) {
    await deps.approvals.transitionExecutionOutcome({
      scope: intent.scope,
      connectionId: intent.connectionId,
      approvalId: approval.id,
      actorUserId: intent.actorUserId,
      fromStates: ["reconciling"],
      toState: "outcome_unknown",
      eventType: "reconciliation_unavailable",
      errorCode: lookup.errorCode,
      now: nowIso,
    });
    return lookup;
  }

  const parsed = wpGetMutationReceiptOutputSchema.safeParse(
    normalizeExternalMcpWordPressPayload(lookup.data),
  );
  if (!parsed.success) {
    await deps.approvals.transitionExecutionOutcome({
      scope: intent.scope,
      connectionId: intent.connectionId,
      approvalId: approval.id,
      actorUserId: intent.actorUserId,
      fromStates: ["reconciling"],
      toState: "outcome_unknown",
      eventType: "reconciliation_parse_error",
      errorCode: "PROTOCOL_ERROR",
      now: nowIso,
    });
    return { ok: false, errorCode: "PROTOCOL_ERROR" };
  }

  const receipt = parsed.data.receipt;
  if (!parsed.data.found || !receipt) {
    await deps.approvals.transitionExecutionOutcome({
      scope: intent.scope,
      connectionId: intent.connectionId,
      approvalId: approval.id,
      actorUserId: intent.actorUserId,
      fromStates: ["reconciling"],
      toState: "failed",
      eventType: "reconciled_not_applied",
      verificationStatus: "verified",
      errorCode: "SERVER_UNAVAILABLE",
      note: "No WordPress receipt found for this idempotency key.",
      now: nowIso,
    });
    return {
      ok: true,
      provenance: "external_untrusted",
      notice: lookup.notice,
      data: parsed.data,
    };
  }

  if (receipt.status === "succeeded") {
    await deps.approvals.transitionExecutionOutcome({
      scope: intent.scope,
      connectionId: intent.connectionId,
      approvalId: approval.id,
      actorUserId: intent.actorUserId,
      fromStates: ["reconciling"],
      toState: "succeeded",
      eventType: "reconciled_succeeded",
      remoteObjectId: receipt.result_post_id,
      remoteReceiptId: receipt.receipt_id,
      afterConcurrencyToken: receipt.after_concurrency_token,
      verificationStatus: "verified",
      errorCode: null,
      now: nowIso,
    });
  } else if (receipt.status === "failed") {
    await deps.approvals.transitionExecutionOutcome({
      scope: intent.scope,
      connectionId: intent.connectionId,
      approvalId: approval.id,
      actorUserId: intent.actorUserId,
      fromStates: ["reconciling"],
      toState: "failed",
      eventType: "reconciled_failed",
      verificationStatus: "verified",
      errorCode: receipt.error_code ?? "SERVER_UNAVAILABLE",
      now: nowIso,
    });
  } else {
    await deps.approvals.transitionExecutionOutcome({
      scope: intent.scope,
      connectionId: intent.connectionId,
      approvalId: approval.id,
      actorUserId: intent.actorUserId,
      fromStates: ["reconciling"],
      toState: "outcome_unknown",
      eventType: "reconciled_in_progress",
      verificationStatus: "unavailable",
      now: nowIso,
    });
  }
  return lookup;
}
