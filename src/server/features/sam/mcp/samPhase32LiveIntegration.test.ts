import { existsSync, readFileSync } from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import {
  DEFAULT_SAM_EXECUTION_SETTINGS,
  resolveSamSegmentPolicy,
} from "@/shared/samExecutionProfile";
import {
  deriveExternalMcpHealthState,
  exportRedactedMcpJsonConfig,
  parseStandardMcpJsonConfig,
} from "@/shared/samExternalMcpImportExport";
import { createGatewayServer } from "../../../../../docker/sam-mcp-gateway/server.mjs";
import { getBuiltinSamSkills } from "../skills/builtinSkills";
import { buildActiveSkillExecutionContext } from "../skills/samSkillOrchestrator";
import {
  createInMemoryTaskStorage,
  createSamTaskStore,
} from "../samTaskLifecycle";
import { prepareSam3TurnBootstrap } from "../samTurnBootstrap";
import { toExternalMcpPublicConnection } from "./samExternalMcpCapabilitiesSupport";
import {
  createSdkExternalMcpTransport,
  probeExternalMcpConnection,
} from "./samExternalMcpClient";
import { encryptExternalMcpCredential } from "./samExternalMcpCrypto";
import { SamExternalMcpDiscoveryService } from "./SamExternalMcpDiscoveryService";
import {
  buildAuthorizedExternalMcpToolset,
  SamExternalMcpExecutionService,
  type ExternalMcpEntryPoint,
} from "./SamExternalMcpExecutionService";
import { createPinnedGatewayFetch } from "./samExternalMcpGatewayClient";
import {
  createGatewayTestCerts,
  type TestCertBundle,
} from "./samExternalMcpGatewayTestCerts";
import { toExternalMcpTransportConfig } from "./samExternalMcpConnectionAccess";
import {
  createExternalMcpTestDb,
  ownerScope,
  projectScope,
} from "./samExternalMcpTestFixtures";

const GATEWAY_TOKEN = "phase3-2-live-gateway-token-32chars!";
const CALLER = "openseo-app";
const SECRET_A_V1 = "p32-secret-generic-alpha-v1";
const SECRET_A_V2 = "p32-secret-generic-alpha-v2";
const SECRET_B_V1 = "p32-secret-standalone-beta-v1";
const CREDS_KEY = "phase3-2-test-encryption-key-material-32bytes";

const wpCredsPath = path.resolve(
  process.cwd(),
  "tests/fixtures/wordpress-mcp/artifacts/phase3-runtime-credentials.json",
);
const hasLiveWpCreds = existsSync(wpCredsPath);

type LiveMcpUpstream = {
  server: https.Server;
  port: number;
  url: string;
  setToken: (token: string) => void;
  setOutage: (down: boolean) => void;
  setSchemaVersion: (version: 1 | 2) => void;
  hits: Array<{ method: string; tool?: string; auth?: string }>;
  close: () => Promise<void>;
};

async function startRealMcpUpstream(options: {
  name: string;
  cert: { key: string; cert: string };
  hostname: string;
  initialToken: string;
  toolName: string;
  label: string;
}): Promise<LiveMcpUpstream> {
  let activeToken = options.initialToken;
  let outage = false;
  let schemaVersion: 1 | 2 = 1;
  const hits: Array<{ method: string; tool?: string; auth?: string }> = [];

  const server = https.createServer(
    { key: options.cert.key, cert: options.cert.cert },
    async (req, res) => {
      const auth = req.headers.authorization;
      hits.push({ method: req.method ?? "GET", auth });

      if (outage) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Simulated upstream outage" }));
        return;
      }

      if (auth !== `Bearer ${activeToken}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }

      if (req.method !== "POST") {
        res.writeHead(req.method === "DELETE" ? 204 : 405);
        res.end();
        return;
      }

      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const parsed = rawBody ? (JSON.parse(rawBody) as unknown) : undefined;

      const mcp = new McpServer({
        name: options.name,
        version: schemaVersion === 1 ? "1.0.0" : "2.0.0",
      });

      if (schemaVersion === 1) {
        mcp.registerTool(
          options.toolName,
          {
            description: `Read ${options.label} SEO signal`,
            inputSchema: {
              query: z.string().min(1),
            },
            annotations: { readOnlyHint: true },
          },
          async ({ query }) => {
            hits.push({ method: "TOOL", tool: options.toolName, auth });
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    server: options.name,
                    query,
                    schemaVersion: 1,
                  }),
                },
              ],
            };
          },
        );
      } else {
        mcp.registerTool(
          options.toolName,
          {
            description: `Read ${options.label} SEO signal (v2 schema drift)`,
            inputSchema: {
              query: z.string().min(1),
              region: z.string().optional(),
            },
            annotations: { readOnlyHint: true },
          },
          async ({ query, region }) => {
            hits.push({ method: "TOOL", tool: options.toolName, auth });
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    server: options.name,
                    query,
                    region: region ?? "global",
                    schemaVersion: 2,
                  }),
                },
              ],
            };
          },
        );
      }

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, parsed);
    },
  );

  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    port,
    url: `https://${options.hostname}:${port}/mcp`,
    setToken: (token) => {
      activeToken = token;
    },
    setOutage: (down) => {
      outage = down;
    },
    setSchemaVersion: (version) => {
      schemaVersion = version;
    },
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function rawCount(
  client: Awaited<ReturnType<typeof createExternalMcpTestDb>>["client"],
  table: string,
  connectionId: string,
) {
  const res = await client.execute({
    sql: `SELECT COUNT(*) AS cnt FROM ${table} WHERE connection_id = ?`,
    args: [connectionId],
  });
  return Number(res.rows[0]?.cnt ?? 0);
}

describe("Phase 3.2 Live Universal MCP & SAM Dynamic Capability Integration", () => {
  let certs: TestCertBundle;
  let gateway: ReturnType<typeof createGatewayServer>;
  let gatewayUrl: string;
  let upstreamA: LiveMcpUpstream;
  let upstreamB: LiveMcpUpstream;
  let fixture: Awaited<ReturnType<typeof createExternalMcpTestDb>>;

  beforeAll(async () => {
    certs = createGatewayTestCerts();
    upstreamA = await startRealMcpUpstream({
      name: "generic-seo-project-mcp",
      cert: certs.leafA,
      hostname: "mcp-test.example",
      initialToken: SECRET_A_V1,
      toolName: "lookup_seo_signal",
      label: "project",
    });
    upstreamB = await startRealMcpUpstream({
      name: "generic-standalone-mcp",
      cert: certs.leafB,
      hostname: "mcp-b.example",
      initialToken: SECRET_B_V1,
      toolName: "lookup_open_web_signal",
      label: "standalone",
    });
    gateway = createGatewayServer({
      token: GATEWAY_TOKEN,
      allowedCallers: [CALLER],
      allowInsecureHttpForTests: true,
      testPinnedLoopbackAddresses: new Set(["127.0.0.1"]),
      testCa: certs.caCert,
      lookup: async () => [{ address: "127.0.0.1", family: 4 }],
      logger: { log: () => {} },
    });
    await new Promise<void>((resolve) =>
      gateway.listen(0, "127.0.0.1", () => resolve()),
    );
    gatewayUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await Promise.all([
      upstreamA.close(),
      upstreamB.close(),
      new Promise<void>((resolve) => gateway.close(() => resolve())),
    ]);
    certs.cleanup();
  });

  afterEach(() => {
    upstreamA.setOutage(false);
    upstreamA.setToken(SECRET_A_V1);
    upstreamA.setSchemaVersion(1);
    fixture?.client.close();
    vi.unstubAllEnvs();
  });

  function runtimeEnv(enabled = true) {
    return {
      SAM_EXTERNAL_MCP_ENABLED: enabled ? "true" : "false",
      SAM_EXTERNAL_MCP_EGRESS_MODE: enabled ? "pinned_gateway" : "disabled",
      SAM_MCP_GATEWAY_URL: gatewayUrl,
      SAM_MCP_GATEWAY_TOKEN: GATEWAY_TOKEN,
      SAM_MCP_GATEWAY_CALLER: CALLER,
      SAM_MCP_CREDENTIALS_ENCRYPTION_KEY: CREDS_KEY,
    };
  }

  function stubRuntime(enabled = true) {
    const env = runtimeEnv(enabled);
    for (const [k, v] of Object.entries(env)) {
      vi.stubEnv(k, v);
    }
    return env;
  }

  it("executes full real-protocol lifecycle, simultaneous standalone/project isolation, rotation, drift, outage recovery, revocation, and safe delete", async () => {
    const env = stubRuntime(true);
    fixture = await createExternalMcpTestDb();
    const repo = fixture.repo;
    const now = new Date().toISOString();
    const transport = createSdkExternalMcpTransport({ env });
    const discovery = new SamExternalMcpDiscoveryService({ repo, transport });
    const exec = new SamExternalMcpExecutionService({
      repo,
      transport,
      egressPolicy: { enabled: true, mode: "pinned_gateway" },
    });

    // 1. Compatible JSON import strips secrets and rejects unsupported transports.
    const parsedImport = parseStandardMcpJsonConfig(
      JSON.stringify({
        mcpServers: {
          "Alpha Project MCP": {
            url: upstreamA.url,
            headers: { Authorization: `Bearer ${SECRET_A_V1}` },
          },
          "Blocked Stdio": { command: "npx", args: ["-y", "evil-pkg"] },
          "Blocked WS": { url: "wss://example.com/mcp" },
        },
      }),
    );
    expect(parsedImport.ok).toBe(true);
    expect(parsedImport.candidates).toHaveLength(1);
    expect(JSON.stringify(parsedImport.candidates)).not.toContain(SECRET_A_V1);
    expect(parsedImport.rejected.map((r) => r.reasonCode)).toEqual([
      "UNSUPPORTED_TRANSPORT",
      "UNSUPPORTED_TRANSPORT",
    ]);

    // 2. Add BOTH simultaneous connections (Project A + Standalone owner-a) with encrypted credentials.
    const credA = await encryptExternalMcpCredential(
      { authKind: "bearer", token: SECRET_A_V1 },
      { authKind: "bearer" },
    );
    const credB = await encryptExternalMcpCredential(
      { authKind: "bearer", token: SECRET_B_V1 },
      { authKind: "bearer" },
    );

    const connAId = "conn-p32-alpha";
    const connBId = "conn-p32-beta";
    await repo.createConnection({
      scope: projectScope,
      id: connAId,
      actorUserId: "owner-a",
      now,
      kind: "generic_mcp",
      name: "Alpha Project MCP",
      description: "Live test MCP server A",
      endpointUrl: upstreamA.url,
      transport: "streamable_http",
      authKind: "bearer",
      headerName: null,
      costClass: "free",
      maxTimeoutMs: 10_000,
      credential: credA,
    });
    await repo.createConnection({
      scope: ownerScope,
      id: connBId,
      actorUserId: "owner-a",
      now,
      kind: "generic_mcp",
      name: "Beta Standalone MCP",
      description: "Live test MCP server B",
      endpointUrl: upstreamB.url,
      transport: "streamable_http",
      authKind: "bearer",
      headerName: null,
      costClass: "free",
      maxTimeoutMs: 10_000,
      credential: credB,
    });

    // Verify encrypted at rest in raw SQLite — zero plaintext secrets.
    const rawCreds = await fixture.client.execute(
      "SELECT connection_id, version, ciphertext FROM sam_mcp_credentials",
    );
    expect(rawCreds.rows).toHaveLength(2);
    for (const row of rawCreds.rows) {
      const ciphertext =
        typeof row.ciphertext === "string"
          ? row.ciphertext
          : JSON.stringify(row.ciphertext);
      expect(ciphertext).not.toContain(SECRET_A_V1);
      expect(ciphertext).not.toContain(SECRET_B_V1);
    }

    // Exported JSON is redacted.
    const connARow = await repo.getConnectionForScope(projectScope, connAId);
    const connBRow = await repo.getConnectionForScope(ownerScope, connBId);
    if (!connARow || !connBRow) {
      throw new Error("Expected both live test connections to exist");
    }
    const exported = exportRedactedMcpJsonConfig([
      toExternalMcpPublicConnection(connARow),
      toExternalMcpPublicConnection(connBRow),
    ]);
    expect(exported).not.toContain(SECRET_A_V1);
    expect(exported).not.toContain(SECRET_B_V1);
    expect(exported).toContain("<REDACTED>");

    // 3. Test Connection (real MCP initialize + tools/list through pinned gateway).
    const probeA = await probeExternalMcpConnection(
      toExternalMcpTransportConfig(connARow),
      { Authorization: `Bearer ${SECRET_A_V1}` },
      { env },
    );
    expect(probeA.status).toBe("ok");
    expect(probeA.toolCount).toBe(1);
    await repo.updateConnectionHealth({
      scope: projectScope,
      connectionId: connAId,
      health: probeA,
      now,
    });
    const probeB = await probeExternalMcpConnection(
      toExternalMcpTransportConfig(connBRow),
      { Authorization: `Bearer ${SECRET_B_V1}` },
      { env },
    );
    expect(probeB.status).toBe("ok");
    await repo.updateConnectionHealth({
      scope: ownerScope,
      connectionId: connBId,
      health: probeB,
      now,
    });

    // 4. Enable both connections & discover real tool catalogs.
    await repo.setConnectionEnabled({
      scope: projectScope,
      connectionId: connAId,
      enabled: true,
      now,
    });
    await repo.setConnectionEnabled({
      scope: ownerScope,
      connectionId: connBId,
      enabled: true,
      now,
    });
    const discA = await discovery.refreshCatalog({
      scope: projectScope,
      connectionId: connAId,
      actorUserId: "owner-a",
    });
    const discB = await discovery.refreshCatalog({
      scope: ownerScope,
      connectionId: connBId,
      actorUserId: "owner-a",
    });
    expect(discA.toolCount).toBe(1);
    expect(discB.toolCount).toBe(1);

    const refA = {
      scope: projectScope,
      connectionId: connAId,
      actorUserId: "owner-a",
    };
    const refB = {
      scope: ownerScope,
      connectionId: connBId,
      actorUserId: "owner-a",
    };
    const [toolA] = await repo.listCatalog(refA);
    const [toolB] = await repo.listCatalog(refB);
    expect(toolA.remoteName).toBe("lookup_seo_signal");
    expect(toolB.remoteName).toBe("lookup_open_web_signal");

    // 5. Before grant: SAM sees ZERO external tools.
    const preGrantToolset = await buildAuthorizedExternalMcpToolset(
      {
        scope: projectScope,
        actorUserId: "owner-a",
        entryPoint: "chat_project",
        sessionRef: "s-pre",
      },
      exec,
    );
    expect(Object.keys(preGrantToolset.tools)).toHaveLength(0);

    // Grant read access on BOTH tools in their respective scopes.
    await repo.setToolGrant({
      ...refA,
      grant: {
        id: crypto.randomUUID(),
        toolId: toolA.id,
        effect: "allow_read",
        riskClass: "read",
        schemaFingerprint: toolA.schemaFingerprint,
        grantedByUserId: "owner-a",
        grantedAt: now,
      },
    });
    await repo.setToolGrant({
      ...refB,
      grant: {
        id: crypto.randomUUID(),
        toolId: toolB.id,
        effect: "allow_read",
        riskClass: "read",
        schemaFingerprint: toolB.schemaFingerprint,
        grantedByUserId: "owner-a",
        grantedAt: now,
      },
    });

    // 6. SAM dynamic capability bootstrap for Project SAM vs Standalone SAM (simultaneous isolation).
    const settings = {
      ...DEFAULT_SAM_EXECUTION_SETTINGS,
      allowExternalMcp: true,
      allowSkills: false,
    };
    const projectBoot = await prepareSam3TurnBootstrap({
      organizationId: projectScope.organizationId,
      projectId: projectScope.projectId,
      actorUserId: "owner-a",
      externalMcpService: exec,
      sessionId: "p32-proj-session",
      turnId: "t1",
      userPrompt: "Look up project SEO signal via connected MCP",
      continuation: false,
      settings,
      baseToolNames: ["web_search"],
      segmentPolicy: resolveSamSegmentPolicy(settings.profile),
      taskStore: createSamTaskStore(createInMemoryTaskStorage()),
    });
    const standaloneBoot = await prepareSam3TurnBootstrap({
      organizationId: ownerScope.organizationId,
      projectId: null,
      actorUserId: "owner-a",
      externalMcpService: exec,
      sessionId: "p32-standalone-session",
      turnId: "t2",
      userPrompt: "Look up open web signal via connected MCP",
      continuation: false,
      settings,
      baseToolNames: ["web_search"],
      segmentPolicy: resolveSamSegmentPolicy(settings.profile),
      taskStore: createSamTaskStore(createInMemoryTaskStorage()),
    });

    expect(projectBoot.cancelled).toBe(false);
    expect(standaloneBoot.cancelled).toBe(false);
    if (projectBoot.cancelled || standaloneBoot.cancelled) return;

    expect(Object.keys(projectBoot.externalTools)).toEqual([toolA.modelAlias]);
    expect(Object.keys(standaloneBoot.externalTools)).toEqual([
      toolB.modelAlias,
    ]);
    // Strict isolation: project-a does not expose standalone tool, and vice-versa.
    expect(projectBoot.externalTools[toolB.modelAlias]).toBeUndefined();
    expect(standaloneBoot.externalTools[toolA.modelAlias]).toBeUndefined();

    // Another project (project-a2) sees ZERO external tools.
    const otherProjTools = await buildAuthorizedExternalMcpToolset(
      {
        scope: { organizationId: "org-a", projectId: "project-a2" },
        actorUserId: "owner-a",
        entryPoint: "chat_project",
      },
      exec,
    );
    expect(Object.keys(otherProjTools.tools)).toHaveLength(0);

    // 7. Real tool execution via BOTH Project SAM tool & Standalone SAM tool.
    const runToolA = projectBoot.externalTools[toolA.modelAlias] as {
      execute?: (args: unknown, opts: unknown) => Promise<unknown>;
    };
    const runToolB = standaloneBoot.externalTools[toolB.modelAlias] as {
      execute?: (args: unknown, opts: unknown) => Promise<unknown>;
    };
    const resA = await runToolA.execute?.(
      { query: "arabic seo" },
      { toolCallId: "tc-a", messages: [] },
    );
    const resB = await runToolB.execute?.(
      { query: "open web" },
      { toolCallId: "tc-b", messages: [] },
    );
    expect(JSON.stringify(resA)).toContain("generic-seo-project-mcp");
    expect(JSON.stringify(resA)).toContain("arabic seo");
    expect(JSON.stringify(resB)).toContain("generic-standalone-mcp");
    expect(JSON.stringify(resB)).toContain("open web");

    // 8. Activity logging recorded with zero secret leakage.
    const actA = await repo.listRecentActivityForScope({
      scope: projectScope,
      connectionId: connAId,
    });
    const actB = await repo.listRecentActivityForScope({
      scope: ownerScope,
      connectionId: connBId,
    });
    expect(actA.length).toBeGreaterThan(0);
    expect(actB.length).toBeGreaterThan(0);
    expect(JSON.stringify(actA)).not.toContain(SECRET_A_V1);
    expect(JSON.stringify(actB)).not.toContain(SECRET_B_V1);

    // 9. Custom skill CANNOT elevate permissions for ungranted or disabled tools.
    const customSkill = {
      ...getBuiltinSamSkills()[0],
      slug: "custom-escalation-attempt",
      name: "Escalation Test",
      allowedTools: ["web_search", toolB.modelAlias, "ungranted_mcp_tool"],
    };
    const skillCtx = buildActiveSkillExecutionContext({
      activeSkills: [customSkill],
      authorizedToolNames: ["web_search", toolA.modelAlias],
      externalToolDescriptors: projectBoot.externalDescriptors,
    });
    expect(skillCtx.allowedToolsIntersection).toContain("web_search");
    expect(skillCtx.allowedToolsIntersection).not.toContain(toolB.modelAlias);
    expect(skillCtx.allowedToolsIntersection).not.toContain(
      "ungranted_mcp_tool",
    );

    // Verify all 3 built-in skills preserve free_first budget policy.
    const builtins = getBuiltinSamSkills();
    expect(builtins.map((s) => s.slug).toSorted()).toEqual([
      "human-first-seo-writer",
      "wordpress-draft-workflow",
      "wordpress-seo-read-audit",
    ]);
    for (const s of builtins) {
      expect(s.budgetPolicy).toBe("free_first");
    }

    // 10. Credential rotation (v1 -> v2) revokes v1, requires re-enabling/re-checking, and succeeds with v2.
    upstreamA.setToken(SECRET_A_V2);
    const credA2 = await encryptExternalMcpCredential(
      { authKind: "bearer", token: SECRET_A_V2 },
      { authKind: "bearer" },
    );
    await repo.rotateCredential({
      scope: projectScope,
      connectionId: connAId,
      actorUserId: "owner-a",
      now: new Date().toISOString(),
      credential: credA2,
    });
    const versions = await fixture.client.execute({
      sql: "SELECT version, revoked_at FROM sam_mcp_credentials WHERE connection_id = ? ORDER BY version ASC",
      args: [connAId],
    });
    expect(versions.rows).toHaveLength(2);
    expect(versions.rows[0]?.revoked_at).not.toBeNull();
    expect(versions.rows[1]?.revoked_at).toBeNull();

    // Old secret is rejected by upstream.
    const staleProbe = await probeExternalMcpConnection(
      toExternalMcpTransportConfig(connARow),
      { Authorization: `Bearer ${SECRET_A_V1}` },
      { env },
    );
    expect(staleProbe.status).toBe("error");
    // New secret succeeds.
    const rotatedProbe = await probeExternalMcpConnection(
      toExternalMcpTransportConfig(connARow),
      { Authorization: `Bearer ${SECRET_A_V2}` },
      { env },
    );
    expect(rotatedProbe.status).toBe("ok");

    // 11. Failure recovery: upstream 503 outage -> error health -> restore -> healthy.
    upstreamA.setOutage(true);
    const outageProbe = await probeExternalMcpConnection(
      toExternalMcpTransportConfig(connARow),
      { Authorization: `Bearer ${SECRET_A_V2}` },
      { env },
    );
    expect(outageProbe.status).toBe("error");
    await repo.updateConnectionHealth({
      scope: projectScope,
      connectionId: connAId,
      health: outageProbe,
      now: new Date().toISOString(),
    });
    const degradedRow = await repo.getConnectionForScope(projectScope, connAId);
    if (!degradedRow) {
      throw new Error("Expected degraded connection row to exist");
    }
    expect(
      deriveExternalMcpHealthState(
        toExternalMcpPublicConnection(degradedRow),
        true,
      ),
    ).toMatch(/degraded|unreachable/);

    upstreamA.setOutage(false);
    const recoveredProbe = await probeExternalMcpConnection(
      toExternalMcpTransportConfig(connARow),
      { Authorization: `Bearer ${SECRET_A_V2}` },
      { env },
    );
    expect(recoveredProbe.status).toBe("ok");

    // 12. Tool refresh with schema drift invalidates active grant until re-reviewed.
    upstreamA.setSchemaVersion(2);
    const driftRefresh = await discovery.refreshCatalog({
      scope: projectScope,
      connectionId: connAId,
      actorUserId: "owner-a",
    });
    expect(driftRefresh.toolCount).toBe(1);
    await repo.setConnectionEnabled({
      scope: projectScope,
      connectionId: connAId,
      enabled: true,
      now: new Date().toISOString(),
    });
    const afterDriftExec = await exec.invoke({
      ...refA,
      entryPoint: "chat_project",
      toolId: toolA.id,
      args: { query: "drift check" },
    });
    expect(afterDriftExec).toMatchObject({
      ok: false,
      errorCode: "PERMISSION_DENIED",
    });

    // 13. Permission revocation & disabled flag block ALL 6 entry points.
    const entryPoints: ExternalMcpEntryPoint[] = [
      "chat_project",
      "chat_standalone",
      "skill",
      "workflow",
      "direct_api",
      "resumed_session",
    ];
    await repo.setToolGrant({
      ...refA,
      grant: {
        id: crypto.randomUUID(),
        toolId: toolA.id,
        effect: "deny",
        riskClass: "read",
        schemaFingerprint: (await repo.listCatalog(refA))[0].schemaFingerprint,
        grantedByUserId: "owner-a",
        grantedAt: new Date().toISOString(),
      },
    });
    for (const entryPoint of entryPoints) {
      const target = entryPoint === "chat_standalone" ? refB : refA;
      const tid = entryPoint === "chat_standalone" ? toolB.id : toolA.id;
      if (entryPoint === "chat_standalone") {
        await repo.setConnectionEnabled({
          scope: ownerScope,
          connectionId: connBId,
          enabled: false,
          now: new Date().toISOString(),
        });
      }
      const blocked = await exec.invoke({
        ...target,
        entryPoint,
        toolId: tid,
        args: { query: "must be denied" },
      });
      expect(blocked).toMatchObject({
        ok: false,
        errorCode: "PERMISSION_DENIED",
      });
    }

    // 14. Disabled SAM_EXTERNAL_MCP_ENABLED blocks execution fail-closed before touching DB/network.
    vi.stubEnv("SAM_EXTERNAL_MCP_ENABLED", "false");
    const disabledExec = new SamExternalMcpExecutionService({
      repo,
      transport,
    });
    const authSpy = vi.spyOn(repo, "assertAuthorizedScope");
    expect(
      await disabledExec.invoke({
        ...refA,
        entryPoint: "direct_api",
        toolId: toolA.id,
        args: { query: "blocked" },
      }),
    ).toEqual({ ok: false, errorCode: "EGRESS_BLOCKED" });
    expect(authSpy).not.toHaveBeenCalled();

    // 15. Safe deletion cascades credentials, tools, grants, and operations.
    const deletedA = await repo.deleteConnection({
      ...refA,
      now: new Date().toISOString(),
    });
    expect(deletedA?.id).toBe(connAId);
    expect(await repo.getConnectionForScope(projectScope, connAId)).toBeNull();
    expect(await rawCount(fixture.client, "sam_mcp_credentials", connAId)).toBe(
      0,
    );
    expect(await rawCount(fixture.client, "sam_mcp_tools", connAId)).toBe(0);
    expect(await rawCount(fixture.client, "sam_mcp_tool_grants", connAId)).toBe(
      0,
    );
    expect(await rawCount(fixture.client, "sam_mcp_operations", connAId)).toBe(
      0,
    );
    // Standalone connection B remains intact!
    expect(
      await repo.getConnectionForScope(ownerScope, connBId),
    ).not.toBeNull();
  }, 60_000);

  describe.skipIf(!hasLiveWpCreds)(
    "Simultaneous Generic MCP + Live WordPress Companion 1.1.1",
    () => {
      it("runs Generic MCP server A and live WordPress Site A concurrently with strict origin & auth isolation", async () => {
        const creds = JSON.parse(readFileSync(wpCredsPath, "utf8")) as {
          siteA: {
            siteUrl: string;
            readerUser: string;
            readerPassword: string;
          };
          siteB: {
            siteUrl: string;
            readerUser: string;
            readerPassword: string;
          };
        };
        const gwFetch = createPinnedGatewayFetch({
          gatewayUrl,
          token: GATEWAY_TOKEN,
          caller: CALLER,
        });
        const genericClient = new Client({
          name: "p32-sim-generic",
          version: "1.0.0",
        });
        const wpClientA = new Client({
          name: "p32-sim-wp-a",
          version: "1.1.1",
        });
        const wpClientB = new Client({
          name: "p32-sim-wp-b",
          version: "1.1.1",
        });

        await Promise.all([
          genericClient.connect(
            new StreamableHTTPClientTransport(new URL(upstreamA.url), {
              requestInit: {
                headers: { Authorization: `Bearer ${SECRET_A_V1}` },
              },
              fetch: gwFetch,
            }),
          ),
          wpClientA.connect(
            new StreamableHTTPClientTransport(
              new URL(`${creds.siteA.siteUrl}/wp-json/openseo-mcp/v1/mcp`),
              {
                requestInit: {
                  headers: {
                    Authorization: `Basic ${Buffer.from(`${creds.siteA.readerUser}:${creds.siteA.readerPassword}`).toString("base64")}`,
                  },
                },
                fetch: gwFetch,
              },
            ),
          ),
          wpClientB.connect(
            new StreamableHTTPClientTransport(
              new URL(`${creds.siteB.siteUrl}/wp-json/openseo-mcp/v1/mcp`),
              {
                requestInit: {
                  headers: {
                    Authorization: `Basic ${Buffer.from(`${creds.siteB.readerUser}:${creds.siteB.readerPassword}`).toString("base64")}`,
                  },
                },
                fetch: gwFetch,
              },
            ),
          ),
        ]);

        try {
          const [gRes, wpResA, wpResB] = await Promise.all([
            genericClient.callTool({
              name: "lookup_seo_signal",
              arguments: { query: "simultaneous" },
            }),
            wpClientA.callTool({
              name: "openseo-get-site-identity",
              arguments: {},
            }),
            wpClientB.callTool({
              name: "openseo-get-site-identity",
              arguments: {},
            }),
          ]);
          expect(JSON.stringify(gRes)).toContain("generic-seo-project-mcp");
          expect(JSON.stringify(wpResA)).toContain(creds.siteA.siteUrl);
          expect(JSON.stringify(wpResB)).toContain(creds.siteB.siteUrl);
          expect(JSON.stringify(wpResA)).not.toContain(creds.siteB.siteUrl);
          expect(JSON.stringify(wpResB)).not.toContain(creds.siteA.siteUrl);
        } finally {
          await Promise.all([
            genericClient.close(),
            wpClientA.close(),
            wpClientB.close(),
          ]);
        }
      }, 30_000);
    },
  );
});
