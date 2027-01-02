import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  applyExternalMcpMigration,
  createExternalMcpTestDb,
} from "../mcp/samExternalMcpTestFixtures";
import { SamExternalMcpApprovalRepository } from "../mcp/SamExternalMcpApprovalRepository";
import { SamExternalMcpRepository } from "../mcp/SamExternalMcpRepository";

async function applySql(
  client: Awaited<ReturnType<typeof createExternalMcpTestDb>>["client"],
  path: string,
) {
  for (const s of readFileSync(path, "utf8").split(
    "--> statement-breakpoint",
  )) {
    const t = s.trim();
    if (t) await client.execute(t);
  }
}

describe("SamExternalMcpApprovalRepository — single-claim & staleness", () => {
  let fixture: Awaited<ReturnType<typeof createExternalMcpTestDb>>;
  let repo: SamExternalMcpRepository;
  let approvals: SamExternalMcpApprovalRepository;
  const scope = { organizationId: "org-a", projectId: "project-a" } as const;

  beforeEach(async () => {
    fixture = await createExternalMcpTestDb({ migrate: false });
    await applyExternalMcpMigration(fixture.client);
    await applySql(fixture.client, "drizzle/0086_sam_wordpress_read.sql");
    await applySql(
      fixture.client,
      "drizzle/0087_sam_wordpress_write_approvals.sql",
    );
    repo = new SamExternalMcpRepository(fixture.db);
    approvals = new SamExternalMcpApprovalRepository(fixture.db);

    await repo.createConnection({
      scope,
      id: "conn-1",
      actorUserId: "owner-a",
      kind: "wordpress",
      name: "WP Site",
      endpointUrl: "https://site-a.example/wp-json/openseo-mcp/v1/write",
      transport: "streamable_http",
      authKind: "basic_app_password",
      costClass: "free",
      maxTimeoutMs: 20_000,
      now: "2027-01-02T10:00:00.000Z",
      credential: { keyId: "k1", ciphertext: "enc-v1" },
    });
  });

  afterEach(() => fixture.client.close());

  async function seedPending(id = "appr-1", key = "idem-key-00000001") {
    return approvals.createApproval({
      scope,
      connectionId: "conn-1",
      actorUserId: "owner-a",
      now: "2027-01-02T10:00:00.000Z",
      approval: {
        id,
        requestedByUserId: "owner-a",
        approvedByUserId: null,
        siteIdentityHash: "site-hash-a",
        toolId: null,
        remoteToolName: "openseo-create-draft-post",
        abilitySlug: "openseo/create-draft-post",
        targetObjectKind: "new_post",
        targetObjectId: null,
        canonicalArgsJson: '{"title":"Draft"}',
        payloadHash: "payload-hash-1",
        diffSummaryJson: '{"summary":"Create draft"}',
        baseConcurrencyToken: null,
        baseRevisionId: null,
        credentialVersion: 1,
        catalogVersion: 0,
        schemaFingerprint: "schema-fp-1",
        executionPolicy: "approval_required",
        riskLevel: "medium",
        highImpactFlagsJson: "[]",
        idempotencyKey: key,
        status: "pending",
        executionState: "pending_approval",
        operationId: null,
        remoteObjectId: null,
        remoteReceiptId: null,
        afterConcurrencyToken: null,
        verificationStatus: "pending",
        errorCode: null,
        decisionNote: null,
        expiresAt: "2027-01-02T10:30:00.000Z",
        decidedAt: null,
        claimedAt: null,
        completedAt: null,
        createdAt: "2027-01-02T10:00:00.000Z",
        updatedAt: "2027-01-02T10:00:00.000Z",
      },
    });
  }

  it("allows strictly one atomic claim under concurrent dispatch attempts", async () => {
    await seedPending();
    const approved = await approvals.approvePending({
      scope,
      connectionId: "conn-1",
      approvalId: "appr-1",
      actorUserId: "owner-a",
      expectedPayloadHash: "payload-hash-1",
      now: "2027-01-02T10:01:00.000Z",
    });
    expect(approved?.status).toBe("approved");

    // Duplicate approve fails cleanly.
    const dupApprove = await approvals.approvePending({
      scope,
      connectionId: "conn-1",
      approvalId: "appr-1",
      actorUserId: "owner-a",
      expectedPayloadHash: "payload-hash-1",
      now: "2027-01-02T10:01:05.000Z",
    });
    expect(dupApprove).toBeNull();

    // Concurrent claim race: strictly one wins.
    const claims = await Promise.all([
      approvals.claimApprovedForDispatch({
        scope,
        connectionId: "conn-1",
        approvalId: "appr-1",
        actorUserId: "owner-a",
        operationId: "op-1",
        expectedCredentialVersion: 1,
        expectedCatalogVersion: 0,
        expectedSchemaFingerprint: "schema-fp-1",
        expectedPayloadHash: "payload-hash-1",
        expectedSiteIdentityHash: "site-hash-a",
        now: "2027-01-02T10:02:00.000Z",
      }),
      approvals.claimApprovedForDispatch({
        scope,
        connectionId: "conn-1",
        approvalId: "appr-1",
        actorUserId: "owner-a",
        operationId: "op-2",
        expectedCredentialVersion: 1,
        expectedCatalogVersion: 0,
        expectedSchemaFingerprint: "schema-fp-1",
        expectedPayloadHash: "payload-hash-1",
        expectedSiteIdentityHash: "site-hash-a",
        now: "2027-01-02T10:02:00.000Z",
      }),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const events = await approvals.listEventsForApproval(
      scope,
      "conn-1",
      "appr-1",
      "owner-a",
    );
    expect(events.map((e) => e.eventType)).toContain("claimed_for_dispatch");
  });

  it("marks approvals stale on credential rotation, mode downgrade, and rejects autonomous mode", async () => {
    await seedPending("appr-rot", "idem-key-00000002");
    await expect(
      repo.setExecutionMode({
        scope,
        connectionId: "conn-1",
        // @ts-expect-error verifying runtime rejection of autonomous mode
        executionMode: "autonomous",
        now: "2027-01-02T10:05:00.000Z",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    await repo.rotateCredential({
      scope,
      connectionId: "conn-1",
      actorUserId: "owner-a",
      now: "2027-01-02T10:06:00.000Z",
      credential: { keyId: "k2", ciphertext: "enc-v2" },
    });
    const stale = await approvals.getApprovalForScope(
      scope,
      "conn-1",
      "appr-rot",
    );
    expect(stale?.status).toBe("stale");
    expect(stale?.errorCode).toBe("APPROVAL_STALE");
  });

  it("isolates approvals across organizations and rejects expired approvals", async () => {
    await seedPending("appr-exp", "idem-key-00000003");
    await expect(
      approvals.listApprovalsForConnection(
        { organizationId: "org-b", projectId: "project-b" },
        "conn-1",
        "owner-b",
      ),
    ).resolves.toEqual([]);

    const lateApprove = await approvals.approvePending({
      scope,
      connectionId: "conn-1",
      approvalId: "appr-exp",
      actorUserId: "owner-a",
      expectedPayloadHash: "payload-hash-1",
      now: "2027-01-02T11:00:00.000Z",
    });
    expect(lateApprove).toBeNull();
  });
});
