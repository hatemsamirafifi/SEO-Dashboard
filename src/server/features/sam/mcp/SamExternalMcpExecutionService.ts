/* eslint-disable max-lines -- keeps unified read, approved-write, and reconciliation entry points together */
import type { SamCapabilityDescriptor } from "../capabilities/samCapabilityRegistry";
import { getSamTraceBus } from "../samTraceBus";
import { jsonSchema, tool as defineTool, type ToolSet } from "ai";
import { SamExternalMcpApprovalRepository } from "./SamExternalMcpApprovalRepository";
import {
  SamExternalMcpRepository,
  type ExternalMcpConnection,
  type ExternalMcpScope,
  type ExternalMcpTool,
} from "./SamExternalMcpRepository";
import type { ExternalMcpServiceConnectionRef } from "./SamExternalMcpService";
import {
  defaultExternalMcpTransport,
  ExternalMcpClientError,
  type ExternalMcpTransportAdapter,
} from "./samExternalMcpClient";
import {
  assertExternalMcpRetryAuthorized,
  auditExternalMcpBlocked,
  describeExternalMcpReadTool,
  externalMcpGrantMatches,
  externalMcpModelAliasPattern,
  frameExternalMcpResult,
  getExternalMcpConnectionAuth,
  isUsableExternalMcpConnection,
  requireExternalMcpNotAborted,
  takeExternalMcpConnectionSlot,
  toExternalMcpTransportConfig,
  type ExternalMcpFramedResult,
  type ExternalMcpGrantRow,
} from "./samExternalMcpConnectionAccess";
import {
  readRuntimeExternalMcpEgressEnv,
  resolveExternalMcpEgressPolicy,
  withExternalMcpAbort,
  type ExternalMcpEgressPolicy,
} from "./samExternalMcpEgress";
import {
  evaluateNestedDispatchPolicy,
  getReviewedWordPressDispatchContract,
  isExternalMcpConnectionReadTool,
  isOpenSeoWordPressConnection,
} from "./samExternalMcpReadPolicy";
import {
  compileAndValidateToolInput,
  computeSchemaFingerprint,
  validateRemoteJsonSchema,
} from "./samExternalMcpSchemaValidator";
import {
  runApprovedWrite,
  runWriteReconciliation,
} from "./samExternalMcpWriteExecution";
import { SamWordPressRepository } from "../wordpress/SamWordPressRepository";

export type ExternalMcpEntryPoint =
  | "chat_project"
  | "chat_standalone"
  | "skill"
  | "workflow"
  | "direct_api"
  | "resumed_session";

export type ExternalMcpInvocationIntent = ExternalMcpServiceConnectionRef & {
  entryPoint: ExternalMcpEntryPoint;
  toolId: string;
  expectedConfigVersion?: number;
  args: unknown;
  sessionRef?: string;
  signal?: AbortSignal;
};

export type ExternalMcpInvocationResult = ExternalMcpFramedResult;

export type ExternalMcpExecutionOptions = {
  repo?: SamExternalMcpRepository;
  approvals?: SamExternalMcpApprovalRepository;
  snapshots?: SamWordPressRepository;
  /** Unit-test overrides. Production uses the runtime policy and guarded SDK. */
  egressPolicy?: ExternalMcpEgressPolicy;
  transport?: ExternalMcpTransportAdapter;
};

export type ExternalMcpApprovedWriteIntent = ExternalMcpServiceConnectionRef & {
  entryPoint: ExternalMcpEntryPoint;
  approvalId: string;
  sessionRef?: string;
  signal?: AbortSignal;
};

export type ExternalMcpReconcileIntent = ExternalMcpServiceConnectionRef & {
  approvalId: string;
  signal?: AbortSignal;
};

export type ExternalMcpToolsetContext = {
  scope: ExternalMcpScope;
  actorUserId: string;
  entryPoint: ExternalMcpEntryPoint;
  sessionRef?: string;
};

export type AuthorizedExternalMcpToolset = {
  tools: ToolSet;
  descriptors: SamCapabilityDescriptor[];
  unavailable: boolean;
};

type Grant = ExternalMcpGrantRow;
const modelAliasPattern = externalMcpModelAliasPattern;
const isUsableConnection = isUsableExternalMcpConnection;
const grantMatches = externalMcpGrantMatches;
const requireNotAborted = requireExternalMcpNotAborted;
const takeConnectionSlot = takeExternalMcpConnectionSlot;
const frameResult = frameExternalMcpResult;
const describeExternalReadTool = describeExternalMcpReadTool;

export class SamExternalMcpExecutionService {
  private readonly repo: SamExternalMcpRepository;
  private readonly approvals: SamExternalMcpApprovalRepository;
  private readonly snapshots: SamWordPressRepository;
  private readonly testPolicy?: ExternalMcpEgressPolicy;
  private readonly transport: ExternalMcpTransportAdapter;

  constructor(options: ExternalMcpExecutionOptions = {}) {
    this.repo = options.repo ?? new SamExternalMcpRepository();
    this.approvals =
      options.approvals ?? new SamExternalMcpApprovalRepository();
    this.snapshots = options.snapshots ?? new SamWordPressRepository();
    const testing = process.env.NODE_ENV === "test";
    this.testPolicy = testing ? options.egressPolicy : undefined;
    this.transport =
      (testing ? options.transport : undefined) ?? defaultExternalMcpTransport;
  }

  private async egressEnabled() {
    return (
      this.testPolicy ??
      resolveExternalMcpEgressPolicy(await readRuntimeExternalMcpEgressEnv())
    ).enabled;
  }

  async invoke(
    intent: ExternalMcpInvocationIntent,
  ): Promise<ExternalMcpInvocationResult> {
    const started = Date.now();
    const trace = getSamTraceBus();
    const turnId = trace.currentTurnId();
    let alias: string | undefined;
    let attempts = 0;
    let result: ExternalMcpInvocationResult;
    try {
      result = await this.invokeRead(intent, {
        selectTool: (tool) => {
          if (modelAliasPattern.test(tool.modelAlias)) alias = tool.modelAlias;
        },
        dispatch: () => ++attempts,
      });
    } catch (error) {
      result = {
        ok: false,
        errorCode:
          error instanceof ExternalMcpClientError
            ? error.code
            : "SERVER_UNAVAILABLE",
      };
    }
    if (turnId && trace.currentTurnId() === turnId) {
      trace.push({
        event: "tool_completed",
        provider: "external_mcp",
        toolName: alias,
        durationMs: Date.now() - started,
        blocked: !result.ok && attempts === 0,
        errorCode: result.ok ? undefined : result.errorCode,
        metadata: { entryPoint: intent.entryPoint, attempts, ok: result.ok },
      });
    }
    return result;
  }

  private async invokeRead(
    intent: ExternalMcpInvocationIntent,
    hooks: {
      selectTool: (tool: ExternalMcpTool) => void;
      dispatch: () => number;
    },
  ): Promise<ExternalMcpInvocationResult> {
    if (!(await this.egressEnabled()))
      throw new ExternalMcpClientError("EGRESS_BLOCKED");
    requireNotAborted(intent.signal);
    await this.repo.assertAuthorizedScope(intent.scope, intent.actorUserId);
    const connection = await this.repo.getConnectionForScope(
      intent.scope,
      intent.connectionId,
    );
    if (
      !isUsableConnection(connection) ||
      (intent.expectedConfigVersion !== undefined &&
        connection.configVersion !== intent.expectedConfigVersion)
    )
      throw new ExternalMcpClientError("PERMISSION_DENIED");

    const timeout = AbortSignal.timeout(connection.maxTimeoutMs);
    const signal = intent.signal
      ? AbortSignal.any([timeout, intent.signal])
      : timeout;
    const [catalog, grants] = await withExternalMcpAbort(
      Promise.all([
        this.repo.listCatalog(intent),
        this.repo.listActiveToolGrants(intent),
      ]),
      signal,
    ).catch((error: unknown) => {
      requireNotAborted(signal);
      throw error;
    });
    const selected = catalog.find((item) => item.id === intent.toolId);
    if (
      !selected ||
      selected.retiredAt !== null ||
      selected.catalogVersion !== connection.catalogVersion
    )
      throw new ExternalMcpClientError("PERMISSION_DENIED");

    hooks.selectTool(selected);
    const grant = grants.find((item) => grantMatches(selected, item));
    const inputSchema: unknown = JSON.parse(selected.inputSchemaJson);
    const contract = isOpenSeoWordPressConnection(connection)
      ? undefined
      : getReviewedWordPressDispatchContract(selected, inputSchema);
    if (
      (!isExternalMcpConnectionReadTool(selected, connection) && !contract) ||
      !evaluateNestedDispatchPolicy(selected.remoteName, intent.args, contract)
    ) {
      await auditExternalMcpBlocked({ repo: this.repo, ref: intent, selected });
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }
    if (!grant) throw new ExternalMcpClientError("PERMISSION_DENIED");
    const validated = compileAndValidateToolInput(inputSchema, intent.args);
    if (!validated.valid) throw new ExternalMcpClientError(validated.errorCode);
    requireNotAborted(signal);
    return this.dispatchRead({
      intent,
      connection,
      selected,
      grant,
      args: validated.data,
      signal,
      onDispatch: hooks.dispatch,
    });
  }

  private async dispatchRead(request: {
    intent: ExternalMcpInvocationIntent;
    connection: ExternalMcpConnection;
    selected: ExternalMcpTool;
    grant: Grant;
    args: unknown;
    signal: AbortSignal;
    onDispatch: () => number;
  }): Promise<ExternalMcpInvocationResult> {
    const { intent, connection, selected, grant, args, signal, onDispatch } =
      request;
    const started = Date.now();
    const id = crypto.randomUUID();
    const release = takeConnectionSlot(connection);
    let pending: Promise<unknown> | undefined;
    let recorded = false;
    let result: ExternalMcpInvocationResult;
    try {
      const { headers, credentialVersion } = await withExternalMcpAbort(
        getExternalMcpConnectionAuth(this.repo, intent, connection),
        signal,
      );
      const argumentHash = await computeSchemaFingerprint(args);
      requireNotAborted(signal);
      const operation = await this.repo.recordOperation({
        ...intent,
        dispatchGuard: {
          configVersion: connection.configVersion,
          catalogVersion: selected.catalogVersion,
          grantId: grant.id,
          schemaFingerprint: selected.schemaFingerprint,
        },
        operation: {
          id,
          idempotencyKey: id,
          operationKind: "read",
          status: "executing",
          argumentHash,
          actorUserId: intent.actorUserId,
          sessionRef: intent.sessionRef,
          toolId: selected.id,
          catalogVersion: selected.catalogVersion,
          credentialVersion,
          createdAt: new Date(started).toISOString(),
        },
      });
      if (!operation) throw new ExternalMcpClientError("PERMISSION_DENIED");
      recorded = true;
      const config = toExternalMcpTransportConfig(connection);
      const call = () => {
        requireNotAborted(signal);
        if (!this.egressEnabled())
          throw new ExternalMcpClientError("EGRESS_BLOCKED");
        onDispatch();
        pending = this.transport.callTool(
          config,
          headers,
          selected.remoteName,
          args,
          signal,
          "read",
          { persistedRead: true },
        );
        return withExternalMcpAbort(pending, signal);
      };
      const raw = await call().catch(async (error: unknown) => {
        requireNotAborted(signal);
        if (
          !(error instanceof ExternalMcpClientError) ||
          error.code !== "SERVER_UNAVAILABLE"
        )
          throw error;
        await withExternalMcpAbort(this.assertRetryAuthorized(request), signal);
        return call();
      });
      result = frameResult(
        selected.outputSchemaJson,
        raw,
        headers,
        isOpenSeoWordPressConnection(connection),
      );
    } catch (error) {
      result = {
        ok: false,
        errorCode: signal.aborted
          ? "TOOL_TIMEOUT"
          : error instanceof ExternalMcpClientError
            ? error.code
            : "SERVER_UNAVAILABLE",
      };
    } finally {
      if (pending) void pending.then(release, release);
      else release();
    }
    if (recorded) {
      const finished = await this.repo.finishOperation({
        ...intent,
        operationId: id,
        status: result.ok ? "ok" : "error",
        errorCode: result.ok ? undefined : result.errorCode,
        durationMs: Date.now() - started,
        now: new Date().toISOString(),
      });
      if (!finished) throw new ExternalMcpClientError("SERVER_UNAVAILABLE");
    }
    return result;
  }

  private async assertRetryAuthorized(request: {
    intent: ExternalMcpInvocationIntent;
    connection: ExternalMcpConnection;
    selected: ExternalMcpTool;
    grant: Grant;
  }) {
    return assertExternalMcpRetryAuthorized({
      repo: this.repo,
      ref: request.intent,
      connection: request.connection,
      selected: request.selected,
      grant: request.grant,
    });
  }

  async buildAuthorizedToolset(
    input: ExternalMcpToolsetContext,
  ): Promise<AuthorizedExternalMcpToolset> {
    const tools: ToolSet = {};
    const descriptors: SamCapabilityDescriptor[] = [];
    if (!(await this.egressEnabled()))
      return { tools, descriptors, unavailable: false };
    await this.repo.assertAuthorizedScope(input.scope, input.actorUserId);
    const connections = await this.repo.listActiveConnectionsForScope(
      input.scope,
    );
    const catalogs = await Promise.all(
      connections.filter(isUsableConnection).map(async (connection) => {
        const ref = { scope: input.scope, connectionId: connection.id };
        const [catalog, grants] = await Promise.all([
          this.repo.listCatalog(ref),
          this.repo.listActiveToolGrants(ref),
        ]);
        const grantsById = new Map(
          grants.map((grant) => [grant.toolId, grant]),
        );
        return catalog
          .filter((item) => {
            const grant = grantsById.get(item.id);
            return (
              grant &&
              item.catalogVersion === connection.catalogVersion &&
              grantMatches(item, grant) &&
              isExternalMcpConnectionReadTool(item, connection) &&
              modelAliasPattern.test(item.modelAlias)
            );
          })
          .map((item) => ({ item, connection }));
      }),
    );
    const entries = catalogs.flat();
    const aliases = new Map<string, number>();
    for (const { item } of entries)
      aliases.set(item.modelAlias, (aliases.get(item.modelAlias) ?? 0) + 1);
    for (const { item, connection } of entries) {
      if (aliases.get(item.modelAlias) !== 1) continue;
      const schema = validateRemoteJsonSchema(JSON.parse(item.inputSchemaJson));
      if (!schema.valid || schema.schema.type !== "object") continue;
      const descriptor = describeExternalReadTool(item, connection);
      descriptors.push(descriptor);
      tools[item.modelAlias] = defineTool({
        description: descriptor.description,
        inputSchema: jsonSchema(schema.schema),
        execute: (args, options) =>
          this.invoke({
            ...input,
            connectionId: connection.id,
            toolId: item.id,
            args,
            signal: options.abortSignal,
          }),
      });
    }
    return { tools, descriptors, unavailable: false };
  }

  async invokeApprovedWrite(
    intent: ExternalMcpApprovedWriteIntent,
  ): Promise<ExternalMcpInvocationResult> {
    return runApprovedWrite(
      {
        repo: this.repo,
        approvals: this.approvals,
        snapshots: this.snapshots,
        transport: this.transport,
        egressEnabled: () => this.egressEnabled(),
        invokeRead: (readIntent) => this.invoke(readIntent),
      },
      intent,
    );
  }

  async reconcileWriteOperation(
    intent: ExternalMcpReconcileIntent,
  ): Promise<ExternalMcpInvocationResult> {
    return runWriteReconciliation(
      {
        repo: this.repo,
        approvals: this.approvals,
        snapshots: this.snapshots,
        transport: this.transport,
        egressEnabled: () => this.egressEnabled(),
        invokeRead: (readIntent) => this.invoke(readIntent),
      },
      intent,
    );
  }
}

export function buildAuthorizedExternalMcpToolset(
  input: ExternalMcpToolsetContext,
  service = new SamExternalMcpExecutionService(),
): Promise<AuthorizedExternalMcpToolset> {
  return service.buildAuthorizedToolset(input);
}
