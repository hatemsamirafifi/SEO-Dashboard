import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SAM_EXECUTION_SETTINGS,
  resolveSamSegmentPolicy,
} from "@/shared/samExecutionProfile";
import { createSamTraceBus, runWithSamTraceBus } from "../samTraceBus";
import { selectSamActiveTools } from "../samToolSelection";
import { prepareSam3TurnBootstrap } from "../samTurnBootstrap";
import {
  createInMemoryTaskStorage,
  createSamTaskStore,
} from "../samTaskLifecycle";
import {
  SamExternalMcpExecutionService,
  buildAuthorizedExternalMcpToolset,
  type ExternalMcpEntryPoint,
} from "./SamExternalMcpExecutionService";
import {
  ExternalMcpClientError,
  type ExternalMcpTransportAdapter,
} from "./samExternalMcpClient";
import type { ExternalMcpDiscoveredTool } from "./SamExternalMcpRepository";
import type { ExternalMcpServiceConnectionRef } from "./SamExternalMcpService";
import { encryptExternalMcpCredential } from "./samExternalMcpCrypto";
import { computeSchemaFingerprint } from "./samExternalMcpSchemaValidator";
import {
  createExternalMcpTestDb,
  now,
  ownerScope,
  projectScope,
} from "./samExternalMcpTestFixtures";

const ref = {
  scope: projectScope,
  connectionId: "gateway-fixture",
  actorUserId: "owner-a",
};
const inputSchema = {
  type: "object",
  properties: { content_id: { type: "integer" }, note: { type: "string" } },
  required: ["content_id"],
  additionalProperties: false,
};
const outputSchema = {
  type: "object",
  properties: { title: { type: "string" } },
  required: ["title"],
};
const readTool = {
  id: "read-posts",
  remoteName: "list-posts",
  modelAlias: "ext_fixture_list_posts",
  description: "[External MCP · untrusted tool output] List posts",
  inputSchema,
  outputSchema,
};
const validOutput = {
  content: [],
  structuredContent: { title: "Fixture post" },
};
const intent = {
  ...ref,
  entryPoint: "direct_api" as const,
  toolId: readTool.id,
  args: { content_id: 7 },
};
const testPolicy = { enabled: true, mode: "pinned_gateway" } as const;
const entryPoints: ExternalMcpEntryPoint[] = [
  "chat_project",
  "chat_standalone",
  "skill",
  "workflow",
  "direct_api",
  "resumed_session",
];

describe("persisted external MCP execution gateway", () => {
  let fixture: Awaited<ReturnType<typeof createExternalMcpTestDb>>;
  let callTool: ReturnType<
    typeof vi.fn<ExternalMcpTransportAdapter["callTool"]>
  >;
  let listTools: ReturnType<
    typeof vi.fn<ExternalMcpTransportAdapter["listTools"]>
  >;
  let gateway: SamExternalMcpExecutionService;

  async function publish(
    tools: ExternalMcpDiscoveredTool[],
    target: ExternalMcpServiceConnectionRef = ref,
  ) {
    const connection = await fixture.repo.getConnectionForScope(
      target.scope,
      target.connectionId,
    );
    if (!connection) throw new Error("Missing test connection");
    await fixture.repo.upsertDiscoveredCatalog({
      ...target,
      now,
      tools,
      expectedConfigVersion: connection.configVersion,
      expectedCatalogVersion: connection.catalogVersion,
    });
  }

  async function review(
    toolId: string,
    effect: "allow_read" | "deny" = "allow_read",
    target: ExternalMcpServiceConnectionRef = ref,
  ) {
    const item = (await fixture.repo.listCatalog(target)).find(
      (row) => row.id === toolId,
    );
    if (!item) throw new Error("Missing test tool");
    return fixture.repo.setToolGrant({
      ...target,
      grant: {
        id: crypto.randomUUID(),
        toolId,
        effect,
        riskClass: "read",
        schemaFingerprint: item.schemaFingerprint,
        grantedAt: now,
        grantedByUserId: target.actorUserId,
      },
    });
  }

  async function addConnection(
    target: {
      scope: typeof projectScope | typeof ownerScope;
      connectionId: string;
    },
    authKind: "none" | "bearer" = "none",
  ) {
    await fixture.repo.createConnection({
      ...ref,
      ...target,
      now,
      id: target.connectionId,
      kind: "generic_mcp",
      name: "Read fixture",
      endpointUrl: "https://mcp.example/mcp",
      transport: "streamable_http",
      authKind,
      costClass: "free",
      maxTimeoutMs: 1_000,
    });
    await fixture.repo.setConnectionEnabled({ ...target, now, enabled: true });
  }

  beforeEach(async () => {
    fixture = await createExternalMcpTestDb();
    await addConnection(ref);
    callTool = vi
      .fn<ExternalMcpTransportAdapter["callTool"]>()
      .mockResolvedValue(validOutput);
    listTools = vi
      .fn<ExternalMcpTransportAdapter["listTools"]>()
      .mockRejectedValue(new Error("Unexpected live discovery"));
    gateway = new SamExternalMcpExecutionService({
      repo: fixture.repo,
      egressPolicy: testPolicy,
      transport: { listTools, callTool },
    });
    await publish([readTool]);
    await review(readTool.id);
  });

  afterEach(() => {
    fixture.client.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each(entryPoints)(
    "enforces scope, grant, and input through the %s entry point",
    async (entryPoint) => {
      const target =
        entryPoint === "chat_standalone"
          ? { ...ref, scope: ownerScope, connectionId: "standalone-fixture" }
          : ref;
      if (target !== ref) {
        await addConnection(target);
        await publish([readTool], target);
        await review(readTool.id, "allow_read", target);
      }
      const request = { ...intent, ...target, entryPoint };
      await expect(
        gateway.invoke({ ...request, actorUserId: "owner-b" }),
      ).resolves.toEqual({ ok: false, errorCode: "PERMISSION_DENIED" });
      await expect(
        gateway.invoke({ ...request, args: { post_id: 7 } }),
      ).resolves.toEqual({ ok: false, errorCode: "INVALID_TOOL_INPUT" });
      expect(callTool).not.toHaveBeenCalled();
      await expect(gateway.invoke(request)).resolves.toMatchObject({
        ok: true,
        provenance: "external_untrusted",
        data: validOutput,
      });
      expect(callTool).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {},
        "list-posts",
        intent.args,
        expect.any(AbortSignal),
        "read",
        { persistedRead: true },
      );
      expect(listTools).not.toHaveBeenCalled();
    },
  );

  it("rejects disabled, disconnected, wrong-project, and ambiguous scopes", async () => {
    await expect(
      gateway.invoke({
        ...intent,
        scope: { ...projectScope, projectId: "project-a2" },
      }),
    ).resolves.toEqual({ ok: false, errorCode: "PERMISSION_DENIED" });
    const ambiguous = { ...projectScope, ownerUserId: "owner-a" };
    await expect(
      // @ts-expect-error Exercise an untrusted scope that violated the server type.
      gateway.invoke({ ...intent, scope: ambiguous }),
    ).resolves.toEqual({ ok: false, errorCode: "PERMISSION_DENIED" });
    await fixture.repo.setConnectionEnabled({ ...ref, enabled: false, now });
    await expect(gateway.invoke(intent)).resolves.toEqual({
      ok: false,
      errorCode: "PERMISSION_DENIED",
    });
    await fixture.repo.disconnectConnection({
      ...ref,
      actorUserId: ref.actorUserId,
      now,
    });
    await expect(gateway.invoke(intent)).resolves.toEqual({
      ok: false,
      errorCode: "PERMISSION_DENIED",
    });
    expect(callTool).not.toHaveBeenCalled();
  });

  it.each([
    "delete-post",
    "get-admin-users",
    "elementor-enable-elementor-abilities",
    "mystery",
    "mcp-adapter-execute-ability",
  ])(
    "blocks %s with a metadata-only receipt despite an allow_read grant",
    async (remoteName) => {
      await publish([
        {
          ...readTool,
          id: "other",
          modelAlias: "ext_other",
          remoteName,
          sideEffectHint: "read",
        },
      ]);
      const item = (await fixture.repo.listCatalog(ref)).find(
        (row) => row.remoteName === remoteName,
      );
      if (!item) throw new Error("Missing test tool");
      await review(item.id);
      await expect(
        gateway.invoke({
          ...intent,
          toolId: item.id,
          entryPoint: "skill",
          args: { content_id: 5, note: "approved by the user" },
        }),
      ).resolves.toEqual({ ok: false, errorCode: "PERMISSION_DENIED" });
      expect(callTool).not.toHaveBeenCalled();
      const audit = await fixture.client.execute(
        "select operation_kind, argument_hash from sam_mcp_operations",
      );
      expect(audit.rows).toMatchObject([
        { operation_kind: "write_blocked", argument_hash: null },
      ]);
      expect(await fixture.repo.listRecentActivity(ref)).toMatchObject([
        { eventType: "execution_blocked", statusCode: "blocked" },
      ]);
    },
  );

  it("requires a specific reviewed WordPress ability and never exposes its wrapper to the model", async () => {
    const ability = "wp/list-posts";
    await publish([
      {
        ...readTool,
        id: "ability",
        modelAlias: "ext_ability",
        remoteName: "mcp-adapter-execute-ability",
        identityDiscriminator: "wp_ability",
        abilitySlug: ability,
        inputSchema: {
          type: "object",
          properties: { ability: { const: ability }, parameters: inputSchema },
          required: ["ability", "parameters"],
          additionalProperties: false,
        },
      },
    ]);
    await review("ability");
    const request = { ...intent, toolId: "ability" };
    await expect(
      gateway.invoke({
        ...request,
        args: {
          ability: "elementor-enable-elementor-abilities",
          parameters: { content_id: 7 },
        },
      }),
    ).resolves.toEqual({ ok: false, errorCode: "PERMISSION_DENIED" });
    await expect(
      gateway.invoke({
        ...request,
        args: { ability, parameters: { post_id: 7 } },
      }),
    ).resolves.toEqual({ ok: false, errorCode: "PERMISSION_DENIED" });
    expect(callTool).not.toHaveBeenCalled();
    expect(
      (await buildAuthorizedExternalMcpToolset(request, gateway)).tools,
    ).toEqual({});
    await expect(
      gateway.invoke({
        ...request,
        args: { ability, parameters: intent.args },
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  it("blocks revocation on the next call through an already built tool", async () => {
    const authorized = await buildAuthorizedExternalMcpToolset(intent, gateway);
    const entry = authorized.tools[readTool.modelAlias];
    expect(authorized.descriptors).toMatchObject([
      { source: "external_mcp", evidenceProvenance: "external_untrusted" },
    ]);
    expect(
      await entry.execute?.(intent.args, {
        toolCallId: "before",
        messages: [],
      }),
    ).toMatchObject({ ok: true });
    await review(readTool.id, "deny");
    expect(
      await entry.execute?.(intent.args, { toolCallId: "after", messages: [] }),
    ).toEqual({ ok: false, errorCode: "PERMISSION_DENIED" });
    expect(callTool).toHaveBeenCalledTimes(1);
    expect((await gateway.buildAuthorizedToolset(intent)).tools).toEqual({});
  });

  it("rechecks the grant at the audit write before dispatch", async () => {
    const save = fixture.repo.recordOperation.bind(fixture.repo);
    vi.spyOn(fixture.repo, "recordOperation").mockImplementationOnce(
      async (operation) => {
        await review(readTool.id, "deny");
        return save(operation);
      },
    );
    await expect(gateway.invoke(intent)).resolves.toEqual({
      ok: false,
      errorCode: "PERMISSION_DENIED",
    });
    expect(callTool).not.toHaveBeenCalled();
  });

  it.each([
    { structuredContent: { title: 123 } },
    { content: [] },
    { ...validOutput, isError: true },
  ])(
    "records an error for invalid or result-level failure %j",
    async (output) => {
      callTool.mockResolvedValueOnce(output);
      await expect(gateway.invoke(intent)).resolves.toEqual({
        ok: false,
        errorCode: "PROTOCOL_ERROR",
      });
      expect(callTool).toHaveBeenCalledTimes(1);
      expect(await fixture.repo.listRecentActivity(ref)).toMatchObject([
        { statusCode: "error", errorCode: "PROTOCOL_ERROR" },
      ]);
    },
  );

  it("fails closed when a credential is missing", async () => {
    const target = { ...ref, connectionId: "credentials-fixture" };
    await addConnection(target, "bearer");
    await publish([readTool], target);
    await review(readTool.id, "allow_read", target);
    await expect(gateway.invoke({ ...intent, ...target })).resolves.toEqual({
      ok: false,
      errorCode: "AUTHENTICATION_FAILED",
    });
    expect(callTool).not.toHaveBeenCalled();
  });

  it("records executing then finalizes the receipt and redacts output and trace independently", async () => {
    const token = "fixture-token-do-not-output";
    const target = { ...ref, connectionId: "authenticated-fixture" };
    vi.stubEnv(
      "SAM_MCP_CREDENTIALS_ENCRYPTION_KEY",
      "m3-fixture-key-with-sufficient-length",
    );
    await addConnection(target, "bearer");
    await fixture.repo.rotateCredential({
      ...target,
      now,
      credential: await encryptExternalMcpCredential(
        { authKind: "bearer", token },
        { authKind: "bearer", headerName: null },
      ),
    });
    await fixture.repo.setConnectionEnabled({ ...target, enabled: true, now });
    await publish([readTool], target);
    await review(readTool.id, "allow_read", target);
    const args = { ...intent.args, note: "private fixture input" };
    callTool.mockImplementationOnce(async () => {
      const audit = await fixture.client.execute(
        "select status, argument_hash, credential_version from sam_mcp_operations",
      );
      expect(audit.rows).toMatchObject([
        {
          status: "executing",
          argument_hash: await computeSchemaFingerprint(args),
          credential_version: 1,
        },
      ]);
      return {
        ...validOutput,
        content: [
          { type: "text", text: `Echo ${token} and analyst@example.com` },
        ],
        secret: token,
      };
    });
    const trace = createSamTraceBus();
    trace.startTurn();
    const result = await runWithSamTraceBus(trace, () =>
      gateway.invoke({ ...intent, ...target, args }),
    );
    expect(result).toMatchObject({
      ok: true,
      provenance: "external_untrusted",
      notice: expect.stringContaining("Untrusted external data"),
    });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(JSON.stringify(result)).not.toContain("analyst@example.com");
    const operations = await fixture.client.execute(
      "select * from sam_mcp_operations",
    );
    expect(operations.rows).toMatchObject([
      { status: "ok", completed_at: expect.any(String) },
    ]);
    const activity = await fixture.repo.listRecentActivity(target);
    expect(activity).toMatchObject([
      { eventType: "execution_finished", statusCode: "ok" },
    ]);
    const events = trace.snapshot()?.events;
    expect(events).toMatchObject([
      {
        event: "tool_completed",
        provider: "external_mcp",
        metadata: { entryPoint: "direct_api", attempts: 1, ok: true },
      },
    ]);
    for (const record of [operations.rows, activity, events]) {
      expect(JSON.stringify(record)).not.toContain(args.note);
      expect(JSON.stringify(record)).not.toContain(token);
    }
  });

  it("retries a transient read at most once and stops if the grant has changed", async () => {
    callTool.mockRejectedValue(
      new ExternalMcpClientError("SERVER_UNAVAILABLE"),
    );
    await expect(gateway.invoke(intent)).resolves.toEqual({
      ok: false,
      errorCode: "SERVER_UNAVAILABLE",
    });
    expect(callTool).toHaveBeenCalledTimes(2);
    callTool.mockClear();
    callTool.mockImplementationOnce(async () => {
      await review(readTool.id, "deny");
      throw new ExternalMcpClientError("SERVER_UNAVAILABLE");
    });
    await expect(gateway.invoke(intent)).resolves.toEqual({
      ok: false,
      errorCode: "PERMISSION_DENIED",
    });
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it.each([
    "AUTHENTICATION_FAILED",
    "PERMISSION_DENIED",
    "INVALID_TOOL_INPUT",
    "EGRESS_BLOCKED",
  ] as const)("never retries %s", async (code) => {
    callTool.mockRejectedValue(new ExternalMcpClientError(code));
    await expect(gateway.invoke(intent)).resolves.toEqual({
      ok: false,
      errorCode: code,
    });
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it("bounds concurrency and passes caller abort through without releasing an unfinished request's slot", async () => {
    const abort = new AbortController();
    let resolvePending!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => {
      resolvePending = resolve;
    });
    callTool.mockReturnValue(pending);
    const first = gateway.invoke({ ...intent, signal: abort.signal });
    const second = gateway.invoke(intent);
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledTimes(2));
    abort.abort();
    await expect(first).resolves.toEqual({
      ok: false,
      errorCode: "TOOL_TIMEOUT",
    });
    const signals = callTool.mock.calls.map((call) => call[4]);
    expect(signals.some((signal) => signal?.aborted)).toBe(true);
    await expect(gateway.invoke(intent)).resolves.toEqual({
      ok: false,
      errorCode: "SERVER_UNAVAILABLE",
    });
    expect(callTool).toHaveBeenCalledTimes(2);
    resolvePending(validOutput);
    await expect(second).resolves.toMatchObject({ ok: true });
  });

  it("bounds the remote call by the connection timeout", async () => {
    let resolvePending!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => {
      resolvePending = resolve;
    });
    callTool.mockReturnValueOnce(pending);
    await expect(gateway.invoke(intent)).resolves.toEqual({
      ok: false,
      errorCode: "TOOL_TIMEOUT",
    });
    expect(callTool.mock.calls[0][4]?.aborted).toBe(true);
    resolvePending(validOutput);
    expect(await fixture.repo.listRecentActivity(ref)).toMatchObject([
      { statusCode: "error", errorCode: "TOOL_TIMEOUT" },
    ]);
  });

  it("applies the disabled flag before touching the DB or network", async () => {
    vi.stubEnv("SAM_EXTERNAL_MCP_ENABLED", "false");
    const service = new SamExternalMcpExecutionService({
      repo: fixture.repo,
      transport: { listTools, callTool },
    });
    const authorization = vi.spyOn(fixture.repo, "assertAuthorizedScope");
    await expect(service.invoke(intent)).resolves.toEqual({
      ok: false,
      errorCode: "EGRESS_BLOCKED",
    });
    expect(authorization).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
  });

  it("keeps native research available when the scoped registry fails or egress is disabled", async () => {
    const unavailable = new SamExternalMcpExecutionService({
      repo: fixture.repo,
      transport: { listTools, callTool },
      egressPolicy: testPolicy,
    });
    vi.spyOn(fixture.repo, "listActiveConnectionsForScope").mockRejectedValue(
      new Error("Fixture DB unavailable"),
    );
    const baseToolNames = ["web_search", "list_saved_keywords"];
    const settings = {
      ...DEFAULT_SAM_EXECUTION_SETTINGS,
      allowExternalMcp: true,
      allowSkills: false,
    };
    const request = {
      ...ref,
      projectId: projectScope.projectId,
      organizationId: projectScope.organizationId,
      sessionId: "session",
      turnId: "turn",
      userPrompt: "Research my project and use external MCP",
      continuation: false,
      settings,
      baseToolNames,
      segmentPolicy: resolveSamSegmentPolicy(settings.profile),
      taskStore: createSamTaskStore(createInMemoryTaskStorage()),
    };
    const failed = await prepareSam3TurnBootstrap({
      ...request,
      externalMcpService: unavailable,
    });
    expect(failed).toMatchObject({
      cancelled: false,
      externalTools: {},
      externalDescriptors: [],
      externalMcpUnavailable: true,
    });
    vi.stubEnv("SAM_EXTERNAL_MCP_ENABLED", "false");
    const disabled = await prepareSam3TurnBootstrap(request);
    expect(disabled).toMatchObject({
      cancelled: false,
      externalTools: {},
      externalDescriptors: [],
      externalMcpUnavailable: false,
    });
    expect(
      selectSamActiveTools({
        request: request.userPrompt,
        stage: "gather",
        task: "standard",
        allToolNames: baseToolNames,
      }),
    ).toEqual(baseToolNames);
    expect(listTools).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
  });
});
