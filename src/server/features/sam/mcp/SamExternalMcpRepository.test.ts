import type { probeExternalMcpConnection } from "./samExternalMcpClient";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalMcpNewConnection } from "./SamExternalMcpRepository";
import { SamExternalMcpService } from "./SamExternalMcpService";
import {
  createExternalMcpTestDb,
  now,
  ownerScope,
  projectScope,
} from "./samExternalMcpTestFixtures";

const connection: ExternalMcpNewConnection = {
  scope: projectScope,
  id: "abc",
  actorUserId: "owner-a",
  now,
  kind: "generic_mcp",
  name: "Fixture",
  endpointUrl: "https://mcp.example/mcp",
  transport: "streamable_http",
  authKind: "bearer",
  costClass: "free",
};
const ref = { scope: projectScope, connectionId: connection.id };
const inputSchema = { type: "object", properties: { q: { type: "string" } } };
const tool = {
  id: "tool-a",
  modelAlias: "external_read",
  remoteName: "read",
  inputSchema,
};

describe("SAM external MCP scoped repository", () => {
  let fixture: Awaited<ReturnType<typeof createExternalMcpTestDb>>;

  beforeEach(async () => {
    fixture = await createExternalMcpTestDb();
  });
  afterEach(() => {
    fixture.client.close();
    vi.unstubAllEnvs();
  });

  it("isolates projects, standalone owners, and organizations and does not query quarantine", async () => {
    const { repo } = fixture;
    const project = await repo.createConnection(connection);
    await expect(
      repo.createConnection({
        ...connection,
        id: "wrong-project-organization",
        scope: { organizationId: "org-a", projectId: "project-b" },
      }),
    ).rejects.toThrow();
    const standalone = await repo.createConnection({
      ...connection,
      scope: ownerScope,
      id: "standalone",
    });
    await repo.upsertLegacyQuarantineEntry({
      id: "legacy",
      organizationId: "org-a",
      legacyServerId: "legacy-id",
      name: "Legacy",
      endpointUrl: connection.endpointUrl,
      transport: connection.transport,
      authKind: "none",
      costClass: "free",
      importedAt: now,
    });
    expect(await repo.listConnectionsForProject("org-a", "project-a")).toEqual([
      project,
    ]);
    expect(
      await repo.listConnectionsForStandaloneOwner("org-a", "owner-a"),
    ).toEqual([standalone]);
    expect(await repo.listConnectionsForProject("org-a", "project-a2")).toEqual(
      [],
    );
    expect(
      await repo.listConnectionsForStandaloneOwner("org-a", "owner-b"),
    ).toEqual([]);
    expect(await repo.listConnectionsForProject("org-b", "project-a")).toEqual(
      [],
    );
    expect(await repo.getConnectionForScope(ownerScope, project.id)).toBeNull();
    expect(
      await repo.getConnectionForScope(projectScope, standalone.id),
    ).toBeNull();
    expect(await repo.getConnectionForScope(projectScope, "legacy")).toBeNull();
    expect(await repo.listActiveConnectionsForScope(projectScope)).toEqual([]);

    const active = await repo.setConnectionEnabled({
      ...ref,
      enabled: true,
      now,
    });
    expect(await repo.listActiveConnectionsForScope(projectScope)).toEqual([
      active,
    ]);
    expect(await repo.listActiveConnectionsForScope(ownerScope)).toEqual([]);
    expect(await repo.listLegacyQuarantineForOrg("org-a")).toMatchObject([
      { id: "legacy" },
    ]);
  });

  it("rotates active credentials atomically, rolls back failed inserts, and keeps increasing versions", async () => {
    const { repo, client } = fixture;
    const encrypted = { keyId: "key-a", ciphertext: "encrypted-a" };
    await repo.createConnection({ ...connection, credential: encrypted });
    const replacement = {
      ...ref,
      now,
      actorUserId: "owner-a",
      credential: { keyId: "key-b", ciphertext: "encrypted-b" },
    };
    await expect(
      repo.rotateCredential({ ...replacement, actorUserId: "missing" }),
    ).rejects.toThrow();
    expect(await repo.getActiveCredential(ref)).toMatchObject({
      version: 1,
      ...encrypted,
    });
    const wrongScope = { organizationId: "org-a", projectId: "project-a2" };
    await expect(
      repo.rotateCredential({ ...replacement, scope: wrongScope }),
    ).resolves.toBeNull();
    const [first, second] = await Promise.all([
      repo.rotateCredential({ ...replacement, expectedConfigVersion: 1 }),
      repo.rotateCredential({ ...replacement, expectedConfigVersion: 1 }),
    ]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(await repo.getActiveCredential(ref)).toMatchObject({
      version: 2,
      revokedAt: null,
    });
    expect(
      (
        await client.execute(
          "select revoked_at from sam_mcp_credentials where version = 1",
        )
      ).rows[0]?.revoked_at,
    ).toBe(now);
    await repo.revokeActiveCredential({ ...ref, now });
    expect(await repo.getActiveCredential(ref)).toBeNull();
    expect(await repo.rotateCredential(replacement)).toMatchObject({
      version: 3,
      revokedAt: null,
    });
  });

  it("keeps tool identity stable, rejects stale catalogs and grants, and revokes grants on schema changes", async () => {
    const { repo, client } = fixture;
    await repo.createConnection(connection);
    const discovery = {
      ...ref,
      expectedConfigVersion: 1,
      expectedCatalogVersion: 0,
      tools: [tool],
      now,
    };
    expect(await repo.upsertDiscoveredCatalog(discovery)).toBe(1);
    expect(await repo.upsertDiscoveredCatalog(discovery)).toBeNull();
    const [discovered] = await repo.listCatalog(ref);
    const base = {
      id: "grant-1",
      toolId: tool.id,
      schemaFingerprint: discovered.schemaFingerprint,
      grantedAt: now,
    };
    await repo.setToolGrant({
      ...ref,
      grant: { ...base, effect: "allow_read" },
    });
    await expect(
      repo.setToolGrant({
        ...ref,
        grant: {
          ...base,
          id: "grant-2",
          effect: "deny",
          grantedByUserId: "missing",
        },
      }),
    ).rejects.toThrow();
    expect(await repo.listActiveToolGrants(ref)).toMatchObject([
      { id: "grant-1" },
    ]);
    await repo.setToolGrant({
      ...ref,
      grant: { ...base, id: "grant-2", effect: "deny" },
    });
    expect(await repo.listActiveToolGrants(ref)).toMatchObject([
      { id: "grant-2", effect: "deny" },
    ]);
    expect(
      (
        await client.execute(
          "select count(*) as n from sam_mcp_tool_grants where revoked_at is null",
        )
      ).rows[0]?.n,
    ).toBe(1);
    const replacement = {
      ...tool,
      id: "another-id",
      modelAlias: "alias-changed",
      inputSchema: { type: "object" },
    };
    expect(
      await repo.upsertDiscoveredCatalog({
        ...discovery,
        expectedCatalogVersion: 1,
        tools: [replacement],
      }),
    ).toBe(2);
    expect(await repo.listCatalog(ref)).toMatchObject([
      { id: tool.id, modelAlias: tool.modelAlias, catalogVersion: 2 },
    ]);
    expect(await repo.listActiveToolGrants(ref)).toEqual([]);
    expect(
      await repo.setToolGrant({
        ...ref,
        grant: { ...base, id: "grant-3", effect: "allow_read" },
      }),
    ).toBeNull();
    expect(
      await repo.upsertDiscoveredCatalog({
        ...discovery,
        expectedCatalogVersion: 2,
        tools: [],
      }),
    ).toBe(3);
    expect(await repo.listCatalog(ref)).toEqual([]);
    expect(
      (await client.execute("select retired_at from sam_mcp_tools")).rows[0]
        ?.retired_at,
    ).toBe(now);
  });

  it("accepts a full bounded catalog and rolls back a refresh with duplicate aliases", async () => {
    const { repo } = fixture;
    await repo.createConnection(connection);
    const tools = Array.from({ length: 250 }, (_, index) => ({
      ...tool,
      id: `tool-${index}`,
      modelAlias: `alias_${index}`,
      remoteName: `name-${index}`,
    }));
    const discovery = {
      ...ref,
      expectedConfigVersion: 1,
      expectedCatalogVersion: 0,
      tools,
      now,
    };
    expect(await repo.upsertDiscoveredCatalog(discovery)).toBe(1);
    expect(await repo.listCatalog(ref)).toHaveLength(250);
    await expect(
      repo.upsertDiscoveredCatalog({
        ...discovery,
        expectedCatalogVersion: 1,
        tools: [{ ...tool, modelAlias: "alias_1" }],
      }),
    ).rejects.toThrow();
    expect(await repo.listCatalog(ref)).toHaveLength(250);
  });

  it("stores only event metadata, rejects cross-connection events, and scopes idempotency", async () => {
    const { repo, client } = fixture;
    await repo.createConnection(connection);
    await repo.createConnection({ ...connection, id: "abc-2" });
    const operation = {
      id: "op",
      operationKind: "read" as const,
      idempotencyKey: "idempotent",
      status: "succeeded",
      createdAt: now,
      actorUserId: "owner-a",
    };
    expect(await repo.recordOperation({ ...ref, operation })).toMatchObject({
      id: "op",
      projectId: "project-a",
    });
    expect(
      await repo.recordOperation({
        ...ref,
        operation: { ...operation, id: "duplicate" },
      }),
    ).toBeNull();
    expect(
      await repo.recordOperation({
        ...ref,
        connectionId: "abc-2",
        operation: { ...operation, id: "second" },
      }),
    ).toMatchObject({ id: "second" });
    const event = {
      id: "event",
      operationId: "op",
      eventType: "completed",
      statusCode: "succeeded",
      durationMs: 10,
      createdAt: now,
      rawArguments: { query: "private" },
      credential: "secret",
    };
    expect(
      await repo.appendOperationEvent({ ...ref, connectionId: "abc-2", event }),
    ).toBeNull();
    await repo.appendOperationEvent({ ...ref, event });
    expect(await repo.listRecentActivity(ref)).toEqual([
      {
        id: "event",
        organizationId: "org-a",
        connectionId: "abc",
        operationId: "op",
        eventType: "completed",
        actorUserId: null,
        statusCode: "succeeded",
        errorCode: null,
        durationMs: 10,
        createdAt: now,
      },
    ]);
    expect(
      await repo.listRecentActivity({
        ...ref,
        scope: { ...projectScope, projectId: "project-a2" },
      }),
    ).toEqual([]);
    expect(
      (
        await client.execute("pragma table_info(sam_mcp_operation_events)")
      ).rows.map(({ name }) => name),
    ).toEqual([
      "id",
      "organization_id",
      "connection_id",
      "operation_id",
      "event_type",
      "actor_user_id",
      "status_code",
      "error_code",
      "duration_ms",
      "created_at",
    ]);
  });

  it("probes before enabling, fails closed after a rebind, and retains disconnect history", async () => {
    const { repo } = fixture;
    vi.stubEnv("SAM_MCP_CREDENTIALS_ENCRYPTION_KEY", "fixture-service-key");
    const probe = vi.fn<typeof probeExternalMcpConnection>().mockResolvedValue({
      status: "ok",
      toolCount: 1,
      durationMs: 10,
      serverInfo: { name: "remote text", version: "remote text" },
    });
    const service = new SamExternalMcpService({
      repo,
      probe,
      probeOptions: {
        dnsLookup: async (_host, type) =>
          type === "A" ? ["93.184.216.34"] : [],
      },
    });
    const { scope, actorUserId } = connection;
    const row = await service.createConnection({
      scope,
      actorUserId,
      config: {
        name: connection.name,
        endpointUrl: connection.endpointUrl,
        authKind: "bearer",
      },
      credentialInput: { authKind: "bearer", token: "fixture-service-token" },
    });
    const input = { scope, actorUserId, connectionId: row.id };
    expect(row.status).toBe("disabled");
    expect(await service.testConnection(input)).toEqual({
      status: "ok",
      toolCount: 1,
      durationMs: 10,
      errorCode: undefined,
    });
    expect(
      await service.setConnectionEnabled({ ...input, enabled: true }),
    ).toMatchObject({ status: "active" });
    expect(probe.mock.calls.at(-1)?.[1]).toEqual({
      authorization: "Bearer fixture-service-token",
    });
    const enabled = await repo.getConnectionForScope(scope, row.id);
    await repo.upsertDiscoveredCatalog({
      ...input,
      expectedConfigVersion: enabled?.configVersion ?? 0,
      expectedCatalogVersion: 0,
      tools: [tool],
      now,
    });
    const [readTool] = await repo.listCatalog(input);
    await repo.setToolGrant({
      ...input,
      grant: {
        id: "pre-rebind-grant",
        toolId: readTool.id,
        effect: "allow_read",
        schemaFingerprint: readTool.schemaFingerprint,
        grantedAt: now,
      },
    });
    await service.updateConnection({
      ...input,
      patch: { endpointUrl: "https://new.example/mcp" },
    });
    expect(await repo.getActiveCredential(input)).toBeNull();
    expect(await repo.listCatalog(input)).toEqual([]);
    expect(await repo.listActiveToolGrants(input)).toEqual([]);
    await expect(
      service.setConnectionEnabled({ ...input, enabled: true }),
    ).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    expect(probe).toHaveBeenCalledTimes(2);
    await service.rotateCredential({
      ...input,
      credentialInput: { authKind: "bearer", token: "fixture-new-token" },
    });
    expect(await service.disconnectConnection(input)).toMatchObject({
      status: "disconnected",
    });
    expect(await repo.getActiveCredential(input)).toBeNull();
    expect(await repo.listRecentActivity(input)).toMatchObject([
      { eventType: "disconnected", actorUserId },
    ]);
    await expect(
      service.setConnectionEnabled({ ...input, enabled: true }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("authorizes delegated owner workspaces without a member row while denying cross-user, missing org, archived, and cross-org projects", async () => {
    const { client, repo } = fixture;
    await client.executeMultiple(`
      INSERT INTO "organization" VALUES ('delegated-local-admin');
      INSERT INTO "user" VALUES ('local-admin');
      INSERT INTO projects (id, organization_id, archived_at) VALUES
        ('delegated-proj-active', 'delegated-local-admin', NULL),
        ('delegated-proj-archived', 'delegated-local-admin', '2026-12-01T00:00:00.000Z');
    `);

    const delegatedProjectScope = {
      organizationId: "delegated-local-admin",
      projectId: "delegated-proj-active",
    };
    const delegatedOwnerScope = {
      organizationId: "delegated-local-admin",
      ownerUserId: "local-admin",
    };

    await expect(
      repo.assertAuthorizedScope(delegatedProjectScope, "local-admin"),
    ).resolves.toBeUndefined();
    await expect(
      repo.assertAuthorizedScope(delegatedOwnerScope, "local-admin"),
    ).resolves.toBeUndefined();
    await expect(
      repo.assertCanManageQuarantine("delegated-local-admin", "local-admin"),
    ).resolves.toBeUndefined();

    // Cross-user access denied
    await expect(
      repo.assertAuthorizedScope(delegatedProjectScope, "owner-a"),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      repo.assertAuthorizedScope(delegatedOwnerScope, "owner-a"),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      repo.assertCanManageQuarantine("delegated-local-admin", "owner-a"),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    // Non-existent delegated org denied
    await expect(
      repo.assertAuthorizedScope(
        { organizationId: "delegated-ghost", ownerUserId: "ghost" },
        "ghost",
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      repo.assertCanManageQuarantine("delegated-ghost", "ghost"),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    // Archived project denied
    await expect(
      repo.assertAuthorizedScope(
        {
          organizationId: "delegated-local-admin",
          projectId: "delegated-proj-archived",
        },
        "local-admin",
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    // Cross-org project denied
    await expect(
      repo.assertAuthorizedScope(
        {
          organizationId: "delegated-local-admin",
          projectId: "project-a",
        },
        "local-admin",
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });
});
