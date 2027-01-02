import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  discardScopedExternalMcpLegacyQuarantine,
  getExternalMcpStatusAndConnections,
  listScopedExternalMcpActivity,
  listScopedExternalMcpLegacyQuarantine,
  listScopedExternalMcpTools,
  promoteScopedExternalMcpLegacyQuarantine,
  rotateScopedExternalMcpCredential,
  saveScopedExternalMcpConnection,
  setScopedExternalMcpToolGrant,
} from "./samExternalMcpCapabilitiesHandler";
import {
  createExternalMcpTestDb,
  now,
  projectScope,
} from "./samExternalMcpTestFixtures";
import { computeSchemaFingerprint } from "./samExternalMcpSchemaValidator";

import { buildWordPressMcpEndpointUrl } from "@/shared/samWordPressEndpoint";
import { SamWordPressAdapterService } from "../wordpress/SamWordPressAdapterService";
import {
  getWordPressSiteCapabilities,
  inspectWordPressReadPreview,
  verifyWordPressSiteIdentity,
} from "../wordpress/samWordPressCapabilitiesHandler";
import {
  createWordPressTestDb,
  wpRef,
} from "../wordpress/samWordPressTestFixtures";

const ownerA = { organizationId: "org-a", userId: "owner-a" };
const memberA = { organizationId: "org-a", userId: "member-a" };
const ownerB = { organizationId: "org-b", userId: "owner-b" };
const projectAScope = { kind: "project" as const, projectId: "project-a" };
const standaloneScope = { kind: "standalone" as const };
const readSchema = {
  type: "object",
  properties: { content_id: { type: "integer" } },
  required: ["content_id"],
  additionalProperties: false,
};
const dnsLookup = (_host: string, type: "A" | "AAAA") =>
  Promise.resolve(type === "A" ? ["8.8.8.8"] : []);

describe("scoped external MCP capabilities handlers (P1-T09)", () => {
  let fixture: Awaited<ReturnType<typeof createExternalMcpTestDb>>;

  beforeEach(async () => {
    fixture = await createExternalMcpTestDb();
    vi.stubEnv(
      "SAM_MCP_CREDENTIALS_ENCRYPTION_KEY",
      "m4-handler-test-key-32bytes!",
    );
  });

  afterEach(() => {
    fixture.client.close();
    vi.unstubAllEnvs();
  });

  it("reports truthful disabled egress status and isolates project and standalone connections", async () => {
    vi.stubEnv("SAM_EXTERNAL_MCP_ENABLED", "false");
    const deps = {
      repo: fixture.repo,
      serviceOptions: { probeOptions: { dnsLookup } },
    };
    const created = await saveScopedExternalMcpConnection(
      ownerA,
      {
        scope: projectAScope,
        config: {
          name: "Project WP Read",
          endpointUrl: "https://mcp.example/mcp",
          authKind: "basic_app_password",
          costClass: "free",
        },
        credential: {
          authKind: "basic_app_password",
          username: "reader-user",
          appPassword: "app-password-secret-value",
        },
      },
      deps,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(JSON.stringify(created)).not.toContain("app-password-secret-value");
    expect(JSON.stringify(created)).not.toContain("ciphertext");

    const projectStatus = await getExternalMcpStatusAndConnections(
      ownerA,
      projectAScope,
      deps,
    );
    expect(projectStatus.ok).toBe(true);
    if (projectStatus.ok) {
      expect(projectStatus.egressPolicy).toEqual({
        enabled: false,
        mode: "disabled",
      });
      expect(projectStatus.canManageQuarantine).toBe(true);
      expect(projectStatus.connections).toHaveLength(1);
    }

    const otherProject = await getExternalMcpStatusAndConnections(
      ownerA,
      { kind: "project", projectId: "project-a2" },
      deps,
    );
    expect(otherProject.ok).toBe(true);
    if (otherProject.ok) expect(otherProject.connections).toHaveLength(0);

    const standalone = await getExternalMcpStatusAndConnections(
      ownerA,
      standaloneScope,
      deps,
    );
    expect(standalone.ok).toBe(true);
    if (standalone.ok) expect(standalone.connections).toHaveLength(0);

    const crossTenant = await getExternalMcpStatusAndConnections(
      ownerB,
      projectAScope,
      deps,
    );
    expect(crossTenant).toMatchObject({
      ok: false,
      errorCode: "PERMISSION_DENIED",
    });
  });

  it("enforces read-only grant eligibility and blocks Elementor/write/schema-mismatched grants", async () => {
    const deps = {
      repo: fixture.repo,
      serviceOptions: { probeOptions: { dnsLookup } },
    };
    const created = await saveScopedExternalMcpConnection(
      ownerA,
      {
        scope: projectAScope,
        config: {
          name: "WP",
          endpointUrl: "https://mcp.example/mcp",
          authKind: "none",
        },
      },
      deps,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const connectionId = created.connection.id;
    await fixture.repo.upsertDiscoveredCatalog({
      scope: projectScope,
      connectionId,
      expectedConfigVersion: created.connection.configVersion,
      expectedCatalogVersion: created.connection.catalogVersion,
      now,
      tools: [
        {
          id: "read-1",
          modelAlias: "ext_conn_list_posts_1111",
          remoteName: "list-posts",
          identityDiscriminator: "mcp_tool",
          abilitySlug: null,
          description: "List posts",
          inputSchema: readSchema,
          sideEffectHint: "read",
        },
        {
          id: "elementor-1",
          modelAlias: "ext_conn_elementor_2222",
          remoteName: "elementor-enable-elementor-abilities",
          identityDiscriminator: "mcp_tool",
          abilitySlug: null,
          description: "Enable Elementor abilities",
          inputSchema: readSchema,
          sideEffectHint: "write",
        },
      ],
    });

    const listed = await listScopedExternalMcpTools(
      ownerA,
      { scope: projectAScope, connectionId },
      deps,
    );
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const readTool = listed.tools.find((t) => t.id === "read-1")!;
    const elementorTool = listed.tools.find((t) => t.id === "elementor-1")!;
    expect(readTool.isReadEligible).toBe(true);
    expect(elementorTool.isReadEligible).toBe(false);

    const allowed = await setScopedExternalMcpToolGrant(
      ownerA,
      {
        scope: projectAScope,
        connectionId,
        toolId: readTool.id,
        effect: "allow_read",
        schemaFingerprint: readTool.schemaFingerprint,
      },
      deps,
    );
    expect(allowed).toEqual({ ok: true, grantEffect: "allow_read" });

    const deniedElementor = await setScopedExternalMcpToolGrant(
      ownerA,
      {
        scope: projectAScope,
        connectionId,
        toolId: elementorTool.id,
        effect: "allow_read",
        schemaFingerprint: elementorTool.schemaFingerprint,
      },
      deps,
    );
    expect(deniedElementor).toMatchObject({
      ok: false,
      errorCode: "PERMISSION_DENIED",
    });

    const badFingerprint = await setScopedExternalMcpToolGrant(
      ownerA,
      {
        scope: projectAScope,
        connectionId,
        toolId: readTool.id,
        effect: "allow_read",
        schemaFingerprint: await computeSchemaFingerprint({ changed: true }),
      },
      deps,
    );
    expect(badFingerprint).toMatchObject({
      ok: false,
      errorCode: "PERMISSION_DENIED",
    });
  });

  it("rotates credentials without exposing secrets and keeps quarantine admin-gated", async () => {
    const deps = {
      repo: fixture.repo,
      serviceOptions: { probeOptions: { dnsLookup } },
    };
    const created = await saveScopedExternalMcpConnection(
      ownerA,
      {
        scope: standaloneScope,
        config: {
          name: "Standalone",
          endpointUrl: "https://mcp.example/mcp",
          authKind: "bearer",
        },
        credential: { authKind: "bearer", token: "initial-secret-token" },
      },
      deps,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const rotated = await rotateScopedExternalMcpCredential(
      ownerA,
      {
        scope: standaloneScope,
        connectionId: created.connection.id,
        credential: { authKind: "bearer", token: "rotated-secret-token" },
      },
      deps,
    );
    expect(rotated).toEqual({ ok: true, version: 2 });

    const activity = await listScopedExternalMcpActivity(
      ownerA,
      { scope: standaloneScope, connectionId: created.connection.id },
      deps,
    );
    expect(activity.ok).toBe(true);
    expect(JSON.stringify(activity)).not.toContain("rotated-secret-token");

    await fixture.repo.upsertLegacyQuarantineEntry({
      id: "mcpq_test_1",
      organizationId: "org-a",
      legacyServerId: "legacy-1",
      name: "Legacy Server",
      endpointUrl: "https://legacy.example/mcp",
      transport: "streamable_http",
      authKind: "none",
      headerName: null,
      costClass: "free",
      allowedToolsJson: "[]",
      blockedToolsJson: "[]",
      readOnlyToolsJson: "[]",
      maxTimeoutMs: 20_000,
      credentialCiphertext: null,
      credentialKeyId: null,
      credentialStatus: "none",
      legacyUpdatedAt: now,
      importedAt: now,
    });

    expect(
      await listScopedExternalMcpLegacyQuarantine(memberA, deps),
    ).toMatchObject({
      ok: false,
      errorCode: "PERMISSION_DENIED",
    });
    const list = await listScopedExternalMcpLegacyQuarantine(ownerA, deps);
    expect(list.ok).toBe(true);
    if (list.ok) expect(list.entries).toHaveLength(1);
    expect(
      await promoteScopedExternalMcpLegacyQuarantine(
        memberA,
        {
          quarantineId: "mcpq_test_1",
          scope: projectAScope,
          requireValidation: false,
        },
        deps,
      ),
    ).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
    expect(
      await discardScopedExternalMcpLegacyQuarantine(
        ownerA,
        { quarantineId: "mcpq_test_1" },
        deps,
      ),
    ).toEqual({ ok: true });
  });
});

describe("scoped WordPress capabilities", () => {
  it("checks actor scope, requires grants, and rejects out-of-bounds preview input", async () => {
    const test = await createWordPressTestDb();
    try {
      await test.connect();
      const invoke = vi.fn();
      const adapter = new SamWordPressAdapterService({
        registry: test.repo,
        snapshots: test.snapshots,
        execution: { invoke },
      });
      const deps = { adapter };
      const ref = { scope: projectAScope, connectionId: wpRef.connectionId };
      await expect(
        getWordPressSiteCapabilities(ownerA, ref, deps),
      ).resolves.toMatchObject({
        ok: true,
        snapshot: null,
        toolStatuses: expect.arrayContaining([
          expect.objectContaining({ status: "missing" }),
        ]),
      });
      await expect(
        getWordPressSiteCapabilities(ownerB, ref, deps),
      ).resolves.toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
      await expect(
        verifyWordPressSiteIdentity(ownerA, ref, deps),
      ).resolves.toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
      const preview = {
        ...ref,
        preview: { ability: "list_content" as const, args: { per_page: 51 } },
      };
      await expect(
        inspectWordPressReadPreview(ownerA, preview, deps),
      ).resolves.toMatchObject({ ok: false, errorCode: "INVALID_TOOL_INPUT" });
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      test.client.close();
    }
  });

  it("builds both dedicated endpoint styles and rejects ambiguous site URLs", () => {
    const site = "https://wp.example/blog";
    expect(buildWordPressMcpEndpointUrl(site + "/", "pretty")).toEqual({
      ok: true,
      siteUrl: site,
      endpointUrl: site + "/wp-json/openseo-mcp/v1/mcp",
    });
    expect(buildWordPressMcpEndpointUrl(site, "plain")).toEqual({
      ok: true,
      siteUrl: site,
      endpointUrl: site + "/?rest_route=/openseo-mcp/v1/mcp",
    });
    for (const url of [
      "http://wp.example",
      "https://user:secret@wp.example",
      "https://@wp.example",
      site + "?rest_route=/other",
      site + "#fragment",
      site + "%0A",
      site + "%3Frest_route=/other",
      site + "%253Frest_route=/other",
      site + "\n",
    ]) {
      expect(buildWordPressMcpEndpointUrl(url, "pretty")).toMatchObject({
        ok: false,
      });
      expect(buildWordPressMcpEndpointUrl(url, "plain")).toMatchObject({
        ok: false,
      });
    }
  });
});
