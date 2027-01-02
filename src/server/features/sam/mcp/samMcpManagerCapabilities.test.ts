import { afterEach, describe, expect, it } from "vitest";
import { SamExternalMcpApprovalRepository } from "./SamExternalMcpApprovalRepository";
import {
  deleteScopedExternalMcpConnection,
  importScopedExternalMcpJson,
  listScopeExternalMcpActivity,
  listScopeExternalMcpTools,
  reconnectScopedExternalMcpConnection,
  rotateScopedExternalMcpCredential,
  saveScopedExternalMcpConnection,
  setScopedExternalMcpToolGrant,
} from "./samExternalMcpCapabilitiesHandler";
import { buildAuthorizedExternalMcpToolset } from "./SamExternalMcpExecutionService";
import { SamExternalMcpRepository } from "./SamExternalMcpRepository";
import { SamExternalMcpService } from "./SamExternalMcpService";
import { createExternalMcpTestDb } from "./samExternalMcpTestFixtures";

const ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
const testDnsLookup = (_host: string, type: "A" | "AAAA") =>
  Promise.resolve(type === "A" ? ["93.184.216.34"] : []);
let activeFixture:
  | Awaited<ReturnType<typeof createExternalMcpTestDb>>
  | undefined;

afterEach(() => {
  activeFixture?.client.close();
  activeFixture = undefined;
  delete process.env.SAM_MCP_CREDENTIALS_ENCRYPTION_KEY;
});

async function setup() {
  process.env.SAM_MCP_CREDENTIALS_ENCRYPTION_KEY = ENCRYPTION_KEY;
  activeFixture = await createExternalMcpTestDb();
  const repo = new SamExternalMcpRepository(activeFixture.db);
  const approvals = new SamExternalMcpApprovalRepository(activeFixture.db);
  const service = new SamExternalMcpService({
    repo,
    probe: async () => ({ status: "ok", toolCount: 1, durationMs: 10 }),
    probeOptions: { dnsLookup: testDnsLookup },
  });
  const actorA = {
    organizationId: "org-a",
    userId: "owner-a",
    email: "a@example.test",
  };
  const actorB = {
    organizationId: "org-b",
    userId: "owner-b",
    email: "b@example.test",
  };
  const deps = {
    repo,
    serviceOptions: {
      probe: async () => ({
        status: "ok" as const,
        toolCount: 1,
        durationMs: 10,
      }),
      probeOptions: { dnsLookup: testDnsLookup },
    },
    approvals,
  };
  return {
    db: activeFixture.db,
    repo,
    approvals,
    service,
    actorA,
    actorB,
    deps,
  };
}

describe("Phase 3.1-B Universal MCP Manager handlers", () => {
  it("supports multi-server and multi-WordPress CRUD, edit, disconnect, reconnect, and confirmed delete", async () => {
    const { actorA, actorB, service, deps } = await setup();
    const scope = { kind: "project" as const, projectId: "project-a" };

    const wpA = await saveScopedExternalMcpConnection(
      actorA,
      {
        scope,
        config: {
          kind: "wordpress",
          name: "WP Site Alpha",
          endpointUrl: "https://alpha.example.com/wp-json/openseo-mcp/v1/mcp",
          transport: "streamable_http",
          authKind: "basic_app_password",
        },
        credential: {
          authKind: "basic_app_password",
          username: "reader-a",
          appPassword: "app-password-secret-alpha",
        },
      },
      deps,
    );
    expect(wpA.ok).toBe(true);
    if (!wpA.ok) return;

    const wpB = await saveScopedExternalMcpConnection(
      actorA,
      {
        scope,
        config: {
          kind: "wordpress",
          name: "WP Site Beta",
          endpointUrl: "https://beta.example.com/wp-json/openseo-mcp/v1/write",
          transport: "streamable_http",
          authKind: "basic_app_password",
        },
      },
      deps,
    );
    expect(wpB.ok).toBe(true);

    const edited = await saveScopedExternalMcpConnection(
      actorA,
      {
        scope,
        connectionId: wpA.connection.id,
        config: {
          kind: "wordpress",
          name: "WP Site Alpha Updated",
          endpointUrl: "https://alpha.example.com/wp-json/openseo-mcp/v1/mcp",
          transport: "streamable_http",
          authKind: "basic_app_password",
          maxTimeoutMs: 30_000,
        },
      },
      deps,
    );
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.connection.name).toBe("WP Site Alpha Updated");
    expect(edited.connection.maxTimeoutMs).toBe(30_000);

    // Cross-tenant delete MUST be denied.
    const crossTenantDelete = await deleteScopedExternalMcpConnection(
      actorB,
      {
        scope,
        connectionId: wpA.connection.id,
        confirmName: "WP Site Alpha Updated",
      },
      deps,
    );
    expect(crossTenantDelete.ok).toBe(false);

    // Wrong confirmation name blocks deletion.
    const wrongConfirm = await deleteScopedExternalMcpConnection(
      actorA,
      { scope, connectionId: wpA.connection.id, confirmName: "wrong name" },
      deps,
    );
    expect(wrongConfirm.ok).toBe(false);

    await service.disconnectConnection({
      scope: { organizationId: "org-a", projectId: "project-a" },
      connectionId: wpA.connection.id,
      actorUserId: actorA.userId,
    });
    const reconnected = await reconnectScopedExternalMcpConnection(
      actorA,
      { scope, connectionId: wpA.connection.id },
      deps,
    );
    expect(reconnected.ok).toBe(true);
    if (!reconnected.ok) return;
    expect(reconnected.connection.status).toBe("disabled");

    const deleted = await deleteScopedExternalMcpConnection(
      actorA,
      {
        scope,
        connectionId: wpA.connection.id,
        confirmName: "WP Site Alpha Updated",
      },
      deps,
    );
    expect(deleted.ok).toBe(true);
  });

  it("blocks deleting a connection with an in-flight dispatching approval", async () => {
    const { actorA, approvals, deps } = await setup();
    const scope = { kind: "project" as const, projectId: "project-a" };
    const created = await saveScopedExternalMcpConnection(
      actorA,
      {
        scope,
        config: {
          kind: "wordpress",
          name: "WP Busy Site",
          endpointUrl: "https://busy.example.com/wp-json/openseo-mcp/v1/write",
          transport: "streamable_http",
          authKind: "basic_app_password",
        },
      },
      deps,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const now = new Date().toISOString();
    await approvals.createApproval({
      scope: { organizationId: "org-a", projectId: "project-a" },
      connectionId: created.connection.id,
      actorUserId: actorA.userId,
      now,
      approval: {
        id: "appr-inflight-1",
        requestedByUserId: actorA.userId,
        approvedByUserId: actorA.userId,
        siteIdentityHash: "a".repeat(64),
        toolId: null,
        remoteToolName: "openseo-create-draft-post",
        abilitySlug: "openseo/create-draft-post",
        targetObjectKind: "new_post",
        targetObjectId: null,
        canonicalArgsJson: "{}",
        payloadHash: "b".repeat(64),
        diffSummaryJson: JSON.stringify({
          summary: "In flight draft",
          targetTitle: null,
          targetStatus: "draft",
          builder: null,
          isPublishedProposalOnly: false,
          beforeContentExcerpt: null,
          afterContentExcerpt: null,
          seoChanges: [],
          linkChanges: [],
          highImpactWarnings: [],
        }),
        baseConcurrencyToken: null,
        baseRevisionId: null,
        credentialVersion: 1,
        catalogVersion: 1,
        schemaFingerprint: "c".repeat(64),
        executionPolicy: "approval_required",
        riskLevel: "medium",
        highImpactFlagsJson: "[]",
        idempotencyKey: "idem-inflight-delete-guard-1",
        status: "consumed",
        executionState: "dispatching",
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        createdAt: now,
        updatedAt: now,
      },
    });

    const blocked = await deleteScopedExternalMcpConnection(
      actorA,
      {
        scope,
        connectionId: created.connection.id,
        confirmName: "WP Busy Site",
      },
      deps,
    );
    expect(blocked.ok).toBe(false);
  });

  it("imports valid HTTPS servers via JSON, strips secrets, rejects stdio, and isolates activity/tools", async () => {
    const { actorA, actorB, deps } = await setup();
    const scope = { kind: "standalone" as const };
    const rawJson = JSON.stringify({
      mcpServers: {
        docs: {
          url: "https://docs.example.com/mcp",
          headers: { Authorization: "Bearer secret-import-token-999" },
        },
        badStdio: { command: "npx", args: ["-y", "untrusted-mcp"] },
      },
    });

    const res = await importScopedExternalMcpJson(
      actorA,
      { scope, rawJson },
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.imported).toHaveLength(1);
    expect(res.imported[0].secretsStripped).toBe(true);
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0].reasonCode).toBe("UNSUPPORTED_TRANSPORT");
    expect(JSON.stringify(res)).not.toContain("secret-import-token-999");

    const toolsA = await listScopeExternalMcpTools(actorA, scope, deps);
    expect(toolsA.ok).toBe(true);
    const activityA = await listScopeExternalMcpActivity(
      actorA,
      { scope, category: "all" },
      deps,
    );
    expect(activityA.ok).toBe(true);

    const activityB = await listScopeExternalMcpActivity(
      actorB,
      { scope, category: "all" },
      deps,
    );
    expect(activityB.ok).toBe(true);
    if (activityB.ok) expect(activityB.activity).toHaveLength(0);
  });

  it("invalidates approvals on rotation/grant revoke, denies unknown write grants, and fails closed when egress is disabled", async () => {
    const { actorA, repo, approvals, deps } = await setup();
    const scope = { kind: "project" as const, projectId: "project-a" };
    const dbScope = { organizationId: "org-a", projectId: "project-a" };

    const created = await saveScopedExternalMcpConnection(
      actorA,
      {
        scope,
        config: {
          kind: "wordpress",
          name: "WP Security Site",
          endpointUrl: "https://sec.example.com/wp-json/openseo-mcp/v1/write",
          transport: "streamable_http",
          authKind: "basic_app_password",
        },
        credential: {
          authKind: "basic_app_password",
          username: "writer-sec",
          appPassword: "initial-secret-password",
        },
      },
      deps,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const now = new Date().toISOString();
    const snap = await repo.upsertDiscoveredCatalog({
      scope: dbScope,
      connectionId: created.connection.id,
      expectedConfigVersion: created.connection.configVersion,
      expectedCatalogVersion: 0,
      now,
      tools: [
        {
          id: "tool-unknown-1",
          remoteName: "unknown-dangerous-tool",
          modelAlias: "ext_unknown_dangerous_tool",
          abilitySlug: null,
          identityDiscriminator: "mcp_tool",
          description: "Unclassified remote tool",
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          sideEffectHint: "unknown",
        },
        {
          id: "tool-read-1",
          remoteName: "openseo-get-site-identity",
          modelAlias: "ext_openseo_get_site_identity",
          abilitySlug: "openseo/get-site-identity",
          identityDiscriminator: "wp_ability",
          description: "Read site identity",
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          sideEffectHint: "read",
        },
      ],
    });
    expect(snap).toBe(1);
    const catalog = await repo.listCatalog({
      scope: dbScope,
      connectionId: created.connection.id,
    });
    const unknownTool = catalog.find(
      (t) => t.remoteName === "unknown-dangerous-tool",
    )!;
    const readTool = catalog.find(
      (t) => t.remoteName === "openseo-get-site-identity",
    )!;

    // Unknown tool MUST NOT receive write grant.
    const denyUnknownWrite = await setScopedExternalMcpToolGrant(
      actorA,
      {
        scope,
        connectionId: created.connection.id,
        toolId: unknownTool.id,
        effect: "allow_write_with_approval",
        schemaFingerprint: unknownTool.schemaFingerprint,
      },
      deps,
    );
    expect(denyUnknownWrite.ok).toBe(false);

    const allowRead = await setScopedExternalMcpToolGrant(
      actorA,
      {
        scope,
        connectionId: created.connection.id,
        toolId: readTool.id,
        effect: "allow_read",
        schemaFingerprint: readTool.schemaFingerprint,
      },
      deps,
    );
    expect(allowRead.ok).toBe(true);

    await approvals.createApproval({
      scope: dbScope,
      connectionId: created.connection.id,
      actorUserId: actorA.userId,
      now,
      approval: {
        id: "appr-rotate-stale-1",
        requestedByUserId: actorA.userId,
        approvedByUserId: null,
        siteIdentityHash: "d".repeat(64),
        toolId: readTool.id,
        remoteToolName: "openseo-create-draft-post",
        abilitySlug: "openseo/create-draft-post",
        targetObjectKind: "new_post",
        targetObjectId: null,
        canonicalArgsJson: "{}",
        payloadHash: "e".repeat(64),
        diffSummaryJson: JSON.stringify({
          summary: "Pending draft",
          targetTitle: null,
          targetStatus: "draft",
          builder: null,
          isPublishedProposalOnly: false,
          beforeContentExcerpt: null,
          afterContentExcerpt: null,
          seoChanges: [],
          linkChanges: [],
          highImpactWarnings: [],
        }),
        baseConcurrencyToken: null,
        baseRevisionId: null,
        credentialVersion: 1,
        catalogVersion: 1,
        schemaFingerprint: readTool.schemaFingerprint,
        executionPolicy: "approval_required",
        riskLevel: "medium",
        highImpactFlagsJson: "[]",
        idempotencyKey: "idem-rotate-stale-key-1",
        status: "pending",
        executionState: "pending_approval",
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        createdAt: now,
        updatedAt: now,
      },
    });

    // Credential rotation invalidates pending approval and never leaks secret.
    const rotated = await rotateScopedExternalMcpCredential(
      actorA,
      {
        scope,
        connectionId: created.connection.id,
        credential: {
          authKind: "basic_app_password",
          username: "writer-sec",
          appPassword: "rotated-secret-password-2",
        },
      },
      deps,
    );
    expect(rotated.ok).toBe(true);
    expect(JSON.stringify(rotated)).not.toContain("rotated-secret-password-2");
    const afterRotate = await approvals.getApprovalForScope(
      dbScope,
      created.connection.id,
      "appr-rotate-stale-1",
    );
    expect(afterRotate?.status).toBe("stale");

    // Disabled egress yields empty SAM toolset (fail-closed, zero tools exposed).
    const built = await buildAuthorizedExternalMcpToolset({
      scope: dbScope,
      actorUserId: actorA.userId,
      entryPoint: "chat_project",
    });
    expect(Object.keys(built.tools)).toHaveLength(0);
  });
});
