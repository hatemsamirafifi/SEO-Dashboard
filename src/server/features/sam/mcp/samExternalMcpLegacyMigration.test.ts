import type { probeExternalMcpConnection } from "./samExternalMcpClient";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptCredentialMap } from "@/server/features/ai/credentialCrypto";
import type { ExternalMcpServerConfig } from "@/shared/samExternalMcp";
import {
  SamExternalMcpService,
  importLegacyKvConnectionsToQuarantine,
} from "./SamExternalMcpService";
import { resolveOriginBoundAuthHeaders } from "./samExternalMcpCrypto";
import {
  createExternalMcpTestDb,
  now,
  ownerScope,
  projectScope,
} from "./samExternalMcpTestFixtures";

const endpointUrl = "https://mcp.example/mcp";
const server = {
  id: "legacy-1",
  organizationId: "org-a",
  name: "Legacy connection",
  endpointUrl,
  authType: "none",
  transport: "streamable_http",
  enabled: true,
  allowedTools: ["allow-read"],
  blockedTools: ["block-write"],
  readOnlyTools: ["read"],
  requireApprovalForWrites: true,
  maxTimeoutMs: 20_000,
  costClass: "free",
  createdAt: now,
  updatedAt: now,
} satisfies ExternalMcpServerConfig;

function legacyKv(...servers: ExternalMcpServerConfig[]) {
  const backing = new Map([
    ["sam3:external_mcp:org-a", JSON.stringify(servers)],
  ]);
  const KV = {
    get: vi.fn(async (key: string) => backing.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => {
      backing.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      backing.delete(key);
    }),
  };
  return { KV, backing };
}

const dnsLookup = async (_host: string, type: "A" | "AAAA") =>
  type === "A" ? ["93.184.216.34"] : [];
describe("SAM external MCP quarantine and legacy migration", () => {
  let fixture: Awaited<ReturnType<typeof createExternalMcpTestDb>>;
  let service: SamExternalMcpService;
  const promotion = {
    organizationId: "org-a",
    actorUserId: "owner-a",
    scope: projectScope,
    requireValidation: false,
  };

  beforeEach(async () => {
    fixture = await createExternalMcpTestDb();
    service = new SamExternalMcpService({
      repo: fixture.repo,
      probeOptions: { dnsLookup },
    });
    vi.stubEnv("SAM_MCP_CREDENTIALS_ENCRYPTION_KEY", "fixture-key-current");
    vi.stubEnv("AI_CREDENTIALS_ENCRYPTION_KEY", "fixture-key-legacy");
  });
  afterEach(() => {
    fixture.client.close();
    vi.unstubAllEnvs();
  });

  it("imports encrypted records once, materializes no connections, and preserves KV verbatim", async () => {
    const { repo } = fixture;
    const ciphertext = await encryptCredentialMap({
      external_mcp: "fixture-legacy-token",
    });
    const legacy = legacyKv(
      { ...server, authType: "bearer", credentialCiphertext: ciphertext },
      {
        ...server,
        id: "legacy-2",
        authType: "bearer",
        credentialCiphertext: "unreadable-blob",
      },
      server,
      { ...server, id: "legacy-3" },
      { ...server, organizationId: "org-b" },
    );
    const original = legacy.backing.get("sam3:external_mcp:org-a");
    const input = { organizationId: "org-a", kvEnv: legacy, repo };
    expect(await importLegacyKvConnectionsToQuarantine(input)).toEqual({
      scanned: 4,
      inserted: 3,
    });
    expect(await importLegacyKvConnectionsToQuarantine(input)).toEqual({
      scanned: 4,
      inserted: 0,
    });
    const rows = await service.listLegacyQuarantineForOrg("org-a", "owner-a");
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          legacyServerId: "legacy-1",
          credentialStatus: "present",
          credentialKeyId: expect.stringMatching(/^v1:/),
        }),
        expect.objectContaining({
          legacyServerId: "legacy-2",
          credentialStatus: "unreadable",
          credentialKeyId: null,
        }),
        expect.objectContaining({
          legacyServerId: "legacy-3",
          credentialStatus: "none",
        }),
      ]),
    );
    const imported = rows.find((row) => row.legacyServerId === server.id);
    expect(imported?.id).toMatch(/^mcpq_[a-f\d]{64}$/);
    expect(imported).not.toHaveProperty("credentialCiphertext");
    expect(
      (await repo.getLegacyQuarantineEntry("org-a", imported?.id ?? ""))
        ?.credentialCiphertext,
    ).toBe(ciphertext);
    expect(await repo.listConnectionsForProject("org-a", "project-a")).toEqual(
      [],
    );
    expect(await repo.listActiveConnectionsForScope(ownerScope)).toEqual([]);
    expect(legacy.backing.get("sam3:external_mcp:org-a")).toBe(original);
    expect(legacy.KV.put).not.toHaveBeenCalled();
    expect(legacy.KV.delete).not.toHaveBeenCalled();
  });

  it("resumes an interrupted import without overwriting existing rows or terminal decisions", async () => {
    const { repo } = fixture;
    const legacy = legacyKv(
      server,
      { ...server, id: "legacy-2" },
      { ...server, id: "legacy-3" },
    );
    const input = { organizationId: "org-a", kvEnv: legacy };
    const insert = repo.upsertLegacyQuarantineEntry.bind(repo);
    const failsMidway = vi
      .spyOn(repo, "upsertLegacyQuarantineEntry")
      .mockImplementationOnce(insert)
      .mockRejectedValueOnce(new Error("interrupted"));
    await expect(
      service.importLegacyKvConnectionsToQuarantine(input),
    ).rejects.toThrow("interrupted");
    failsMidway.mockRestore();
    const [first] = await repo.listLegacyQuarantineForOrg("org-a");
    expect(first.legacyServerId).toBe("legacy-1");
    await service.promoteLegacyQuarantinedConnection({
      ...promotion,
      quarantineId: first.id,
    });
    expect(await service.importLegacyKvConnectionsToQuarantine(input)).toEqual({
      scanned: 3,
      inserted: 2,
    });
    const rows = await repo.listLegacyQuarantineForOrg("org-a");
    const second = rows.find((row) => row.legacyServerId === "legacy-2");
    await service.discardLegacyQuarantinedConnection({
      ...promotion,
      quarantineId: second?.id ?? "",
    });
    legacy.backing.set(
      "sam3:external_mcp:org-a",
      JSON.stringify([
        { ...server, name: "Updated" },
        { ...server, id: "legacy-2", name: "Updated" },
      ]),
    );
    expect(await service.importLegacyKvConnectionsToQuarantine(input)).toEqual({
      scanned: 2,
      inserted: 0,
    });
    expect(await repo.listLegacyQuarantineForOrg("org-a")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: first.id,
          name: server.name,
          importStatus: "promoted",
        }),
        expect.objectContaining({
          id: second?.id,
          name: server.name,
          importStatus: "discarded",
        }),
      ]),
    );
    for (const quarantineId of [first.id, second?.id ?? ""]) {
      await expect(
        service.promoteLegacyQuarantinedConnection({
          ...promotion,
          quarantineId,
        }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    }
  });

  it("rejects cross-tenant, non-admin, cross-owner, and ambiguous targets", async () => {
    const { repo } = fixture;
    await service.importLegacyKvConnectionsToQuarantine({
      organizationId: "org-a",
      kvEnv: legacyKv(server),
    });
    const [{ id: quarantineId }] =
      await repo.listLegacyQuarantineForOrg("org-a");
    for (const override of [
      {
        organizationId: "org-b",
        actorUserId: "owner-b",
        scope: { organizationId: "org-b", projectId: "project-b" },
      },
      { scope: { organizationId: "org-a", projectId: "project-b" } },
      { actorUserId: "member-a" },
      { scope: { organizationId: "org-a", ownerUserId: "member-a" } },
      {
        scope: {
          organizationId: "org-a",
          projectId: "project-a",
          ownerUserId: "owner-a",
        },
      },
      { scope: { organizationId: "org-a" } },
    ]) {
      const invalid = { ...promotion, quarantineId, ...override } as Parameters<
        typeof service.promoteLegacyQuarantinedConnection
      >[0];
      await expect(
        service.promoteLegacyQuarantinedConnection(invalid),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    }
    for (const [organizationId, actorUserId] of [
      ["org-a", "owner-b"],
      ["org-b", "owner-b"],
      ["org-a", "member-a"],
    ]) {
      await expect(
        service.discardLegacyQuarantinedConnection({
          organizationId,
          actorUserId,
          quarantineId,
        }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    }
    expect(
      (await repo.getLegacyQuarantineEntry("org-a", quarantineId))
        ?.importStatus,
    ).toBe("quarantined");
    expect(await repo.listConnectionsForProject("org-a", "project-a")).toEqual(
      [],
    );
  });

  it("requires replacement for unreadable or missing credentials and protects endpoint validation", async () => {
    const { repo } = fixture;
    await service.importLegacyKvConnectionsToQuarantine({
      organizationId: "org-a",
      kvEnv: legacyKv(
        { ...server, authType: "bearer", credentialCiphertext: "unreadable" },
        { ...server, id: "missing", authType: "bearer" },
        { ...server, id: "bad-url", endpointUrl: "https://127.0.0.1/mcp" },
      ),
    });
    const rows = await repo.listLegacyQuarantineForOrg("org-a");
    for (const row of rows.filter((entry) => entry.authKind === "bearer")) {
      await expect(
        service.promoteLegacyQuarantinedConnection({
          ...promotion,
          quarantineId: row.id,
        }),
      ).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    }
    const blocked = rows.find((row) => row.legacyServerId === "bad-url");
    await expect(
      service.promoteLegacyQuarantinedConnection({
        ...promotion,
        quarantineId: blocked?.id ?? "",
      }),
    ).rejects.toMatchObject({ code: "EGRESS_BLOCKED" });
    const unreadable = rows.find((row) => row.legacyServerId === server.id);
    const connection = await service.promoteLegacyQuarantinedConnection({
      ...promotion,
      quarantineId: unreadable?.id ?? "",
      credentialInput: { authKind: "bearer", token: "fixture-replacement" },
    });
    expect(connection).toMatchObject({
      status: "disabled",
      executionMode: "analysis_only",
      catalogVersion: 0,
    });
    const activeCredential = await repo.getActiveCredential({
      scope: projectScope,
      connectionId: connection.id,
    });
    await expect(
      resolveOriginBoundAuthHeaders({
        expectedOrigin: "https://mcp.example",
        targetUrl: endpointUrl,
        authKind: "bearer",
        activeCredential,
      }),
    ).resolves.toEqual({ authorization: "Bearer fixture-replacement" });
    expect(await repo.listActiveConnectionsForScope(projectScope)).toEqual([]);
  });

  it("rolls back the promotion, credential and audit writes together, then re-encrypts on retry", async () => {
    const { client, repo } = fixture;
    const ciphertext = await encryptCredentialMap({
      external_mcp: "legacy-login:fixture-app-password",
    });
    await service.importLegacyKvConnectionsToQuarantine({
      organizationId: "org-a",
      kvEnv: legacyKv({
        ...server,
        authType: "basic_app_password",
        credentialCiphertext: ciphertext,
      }),
    });
    const [{ id: quarantineId }] =
      await repo.listLegacyQuarantineForOrg("org-a");
    const input = { ...promotion, scope: ownerScope, quarantineId };
    await client.execute(`create trigger reject_event before insert on sam_mcp_operation_events
      begin select raise(abort, 'forced promotion rollback'); end`);
    await expect(
      service.promoteLegacyQuarantinedConnection(input),
    ).rejects.toThrow();
    expect(
      await repo.getLegacyQuarantineEntry("org-a", quarantineId),
    ).toMatchObject({
      importStatus: "quarantined",
      credentialCiphertext: ciphertext,
      promotedConnectionId: null,
    });
    expect(
      await repo.listConnectionsForStandaloneOwner("org-a", "owner-a"),
    ).toEqual([]);
    expect(
      (await client.execute("select 1 from sam_mcp_credentials")).rows,
    ).toEqual([]);
    expect(
      (await client.execute("select 1 from sam_mcp_operation_events")).rows,
    ).toEqual([]);
    await client.execute("drop trigger reject_event");

    const probe = vi
      .fn<typeof probeExternalMcpConnection>()
      .mockResolvedValueOnce({
        status: "error",
        errorCode: "AUTHENTICATION_FAILED",
        toolCount: 0,
        durationMs: 3,
      })
      .mockResolvedValue({ status: "ok", toolCount: 2, durationMs: 3 });
    const online = new SamExternalMcpService({
      repo,
      probe,
      probeOptions: { dnsLookup },
    });
    const valid = { ...input, requireValidation: true };
    await expect(
      online.promoteLegacyQuarantinedConnection(valid),
    ).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    expect(
      (await repo.getLegacyQuarantineEntry("org-a", quarantineId))
        ?.importStatus,
    ).toBe("quarantined");
    const results = await Promise.allSettled([
      online.promoteLegacyQuarantinedConnection(valid),
      online.promoteLegacyQuarantinedConnection(valid),
    ]);
    const [connection] = await repo.listConnectionsForStandaloneOwner(
      "org-a",
      "owner-a",
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(connection).toMatchObject({
      status: "disabled",
      executionMode: "analysis_only",
    });
    expect(probe.mock.calls.at(-1)?.[1]).toEqual({
      authorization: `Basic ${Buffer.from("legacy-login:fixture-app-password").toString("base64")}`,
    });
    const ref = { scope: ownerScope, connectionId: connection.id };
    const credential = await repo.getActiveCredential(ref);
    expect(credential?.ciphertext).not.toBe(ciphertext);
    expect(credential?.version).toBe(1);
    expect(await repo.listRecentActivity(ref)).toMatchObject([
      { eventType: "legacy_promoted" },
    ]);
    expect(await repo.listCatalog(ref)).toEqual([]);
    expect(await repo.listActiveToolGrants(ref)).toEqual([]);
  });
});
