import https from "node:https";
import type http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createGatewayServer } from "../../../../../docker/sam-mcp-gateway/server.mjs";
import {
  createPinnedGatewayFetch,
  resolveExternalMcpGatewayConfig,
} from "./samExternalMcpGatewayClient";
import {
  ExternalMcpEgressError,
  resolveExternalMcpRuntimePolicy,
} from "./samExternalMcpEgress";
import { createSdkExternalMcpTransport } from "./samExternalMcpClient";
import {
  createGatewayTestCerts,
  type TestCertBundle,
} from "./samExternalMcpGatewayTestCerts";

const TOKEN = "phase1-1-test-gateway-token-value";
const CALLER = "openseo-app";

async function listen(server: http.Server | https.Server): Promise<number> {
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return (server.address() as AddressInfo).port;
}

async function closeServer(server: http.Server | https.Server) {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

function rawConnectRequest(port: number, target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
    });
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
}

function buildConfig(port: number, maxResponseBytes?: number) {
  return {
    gatewayUrl: `http://127.0.0.1:${port}`,
    token: TOKEN,
    caller: CALLER,
    maxResponseBytes,
  };
}

function mcpConfig(endpointUrl: string, id: string) {
  return {
    id,
    organizationId: "org-test",
    name: id,
    endpointUrl,
    authType: "bearer" as const,
    transport: "streamable_http" as const,
    costClass: "free" as const,
    maxTimeoutMs: 5_000,
    enabled: true,
    allowedTools: [],
    blockedTools: [],
    readOnlyTools: [],
    requireApprovalForWrites: true,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
  };
}

describe("Phase 1.1 real outbound MCP gateway security & conformance (20 vectors)", () => {
  let certs: TestCertBundle;
  const activeServers: Array<http.Server | https.Server> = [];

  beforeAll(() => {
    certs = createGatewayTestCerts();
  });

  afterAll(() => {
    certs.cleanup();
  });

  afterEach(async () => {
    while (activeServers.length > 0) {
      await closeServer(activeServers.pop()!);
    }
  });

  function track<T extends http.Server | https.Server>(srv: T): T {
    activeServers.push(srv);
    return srv;
  }

  function startGateway(
    overrides: Partial<Parameters<typeof createGatewayServer>[0]> = {},
  ) {
    return track(
      createGatewayServer({
        token: TOKEN,
        allowedCallers: [CALLER],
        allowInsecureHttpForTests: true,
        testPinnedLoopbackAddresses: new Set(["127.0.0.1"]),
        testCa: certs.caCert,
        lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        ...overrides,
      }),
    );
  }

  function createMcpUpstream(
    leaf: { key: string; cert: string },
    label: string,
    hits: Array<{ method: string; url: string; auth?: string }>,
  ) {
    let sessionId: string | null = null;
    return track(
      https.createServer(leaf, (req, res) => {
        hits.push({
          method: req.method ?? "",
          url: req.url ?? "",
          auth: req.headers.authorization,
        });
        if (req.url === "/redirect") {
          res.writeHead(302, {
            location: "https://mcp-b.example/stolen",
          });
          res.end("redirecting");
          return;
        }
        if (req.url === "/oversized") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: "x".repeat(4096) }));
          return;
        }
        if (req.url === "/sse-ok") {
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
          });
          res.write('event: message\ndata: {"ok":true}\n\n');
          res.end();
          return;
        }
        if (req.url === "/sse-big") {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(`data: ${"y".repeat(2048)}\n\n`);
          res.end();
          return;
        }
        if (req.url === "/slow") {
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { "content-type": "application/json" });
              res.end('{"late":true}');
            }
          }, 2_000);
          return;
        }
        if (req.method === "DELETE") {
          sessionId = null;
          res.writeHead(204);
          res.end();
          return;
        }
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            id?: number;
            method?: string;
            params?: { name?: string };
          };
          if (body.method === "initialize") {
            sessionId = `sess-${label}`;
            res.writeHead(200, {
              "content-type": "application/json",
              "mcp-session-id": sessionId,
            });
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                result: {
                  protocolVersion: "2025-11-25",
                  capabilities: { tools: {} },
                  serverInfo: { name: label, version: "1.0.0" },
                },
              }),
            );
            return;
          }
          if (body.method === "notifications/initialized") {
            res.writeHead(202);
            res.end();
            return;
          }
          if (body.method === "tools/list") {
            res.writeHead(200, {
              "content-type": "application/json",
              ...(sessionId ? { "mcp-session-id": sessionId } : {}),
            });
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                result: {
                  tools: [
                    {
                      name: "list-posts",
                      description: "Read posts",
                      inputSchema: { type: "object", properties: {} },
                      annotations: { readOnlyHint: true },
                    },
                  ],
                },
              }),
            );
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                content: [
                  {
                    type: "text",
                    text: `${label}:${req.headers.authorization ?? "none"}`,
                  },
                ],
              },
            }),
          );
        });
      }),
    );
  }

  it("vectors 1-7: pins DNS once (rebinding resistant) and blocks private, mapped, NAT64, loopback, mixed & failed DNS", async () => {
    const hits: Array<{ method: string; url: string; auth?: string }> = [];
    const upstream = createMcpUpstream(certs.leafA, "site-a", hits);
    const upPort = await listen(upstream);
    let lookupCalls = 0;
    const gw = startGateway({
      lookup: async () => {
        lookupCalls += 1;
        return lookupCalls === 1
          ? [{ address: "127.0.0.1", family: 4 }]
          : [{ address: "10.0.0.9", family: 4 }];
      },
    });
    const gwPort = await listen(gw);
    const gwFetch = createPinnedGatewayFetch(buildConfig(gwPort));

    // Vector 1: DNS rebinding — 1st lookup pinned, 2nd never consulted.
    const okRes = await gwFetch(`https://mcp-test.example:${upPort}/sse-ok`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(okRes.status).toBe(200);
    expect(lookupCalls).toBe(1);
    expect(hits).toHaveLength(1);

    // Vectors 2-7: strict default gateway (no loopback override).
    const strictAnswers: Array<string[] | "fail"> = [
      ["10.0.0.1"],
      ["172.16.0.1"],
      ["192.168.1.1"],
      ["fc00::1"],
      ["::ffff:127.0.0.1"],
      ["::ffff:10.0.0.1"],
      ["64:ff9b::93.184.216.34"],
      ["64:ff9b:1::1"],
      ["127.0.0.1"],
      ["::1"],
      ["169.254.169.254"],
      ["fe80::1"],
      ["93.184.216.34", "10.0.0.1"],
      "fail",
    ];
    for (const answer of strictAnswers) {
      const strictGw = startGateway({
        allowInsecureHttpForTests: false,
        testPinnedLoopbackAddresses: new Set(),
        lookup: async () => {
          if (answer === "fail") throw new Error("DNS down");
          return answer.map((address) => ({
            address,
            family: address.includes(":") ? 6 : 4,
          }));
        },
      });
      const port = await listen(strictGw);
      const res = await fetch(`http://127.0.0.1:${port}/v1/mcp/forward`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${TOKEN}`,
          "x-openseo-caller": CALLER,
        },
        body: JSON.stringify({
          targetUrl: "https://mcp-test.example/mcp",
          expectedOrigin: "https://mcp-test.example",
          method: "POST",
        }),
      });
      expect(res.status).toBe(400);
      expect(res.headers.get("x-sam-mcp-gateway-error")).toBe("EGRESS_BLOCKED");
    }
  });

  it("vectors 8-11: blocks bad schemes, redirects, origin mismatch, and invalid/mismatched TLS certs", async () => {
    const hitsA: Array<{ method: string; url: string; auth?: string }> = [];
    const hitsB: Array<{ method: string; url: string; auth?: string }> = [];
    const upA = createMcpUpstream(certs.leafA, "a", hitsA);
    const upB = createMcpUpstream(certs.leafB, "b", hitsB);
    const wrongTls = createMcpUpstream(certs.wrongLeaf, "wrong", []);
    const [portA, portWrong] = await Promise.all([
      listen(upA),
      listen(upB).then(() => listen(wrongTls)),
    ]);

    const gwDefault = startGateway({
      allowInsecureHttpForTests: false,
      testPinnedLoopbackAddresses: new Set(),
    });
    const gwTest = startGateway();
    const gwNoCa = startGateway({ testCa: undefined });
    const [pDefault, pTest, pNoCa] = await Promise.all([
      listen(gwDefault),
      listen(gwTest),
      listen(gwNoCa),
    ]);

    // Vector 8: schemes & embedded userinfo.
    for (const bad of [
      "http://mcp-test.example/mcp",
      "file:///etc/passwd",
      "ftp://mcp-test.example/mcp",
      "https://user:pass@mcp-test.example/mcp",
    ]) {
      const r = await fetch(`http://127.0.0.1:${pDefault}/v1/mcp/forward`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${TOKEN}`,
          "x-openseo-caller": CALLER,
        },
        body: JSON.stringify({ targetUrl: bad, method: "POST" }),
      });
      expect(r.status).toBe(400);
      expect(r.headers.get("x-sam-mcp-gateway-error")).toBe("INVALID_ENDPOINT");
    }

    // Vector 9: redirect blocked; second server receives 0 hits.
    const gwFetch = createPinnedGatewayFetch(buildConfig(pTest));
    await expect(
      gwFetch(`https://mcp-test.example:${portA}/redirect`, {
        method: "POST",
        headers: { authorization: "Bearer top-secret" },
      }),
    ).rejects.toMatchObject({ code: "REDIRECT_BLOCKED" });
    expect(hitsB).toHaveLength(0);

    // Vector 10: cross-origin credential leakage prevented.
    const cross = await fetch(`http://127.0.0.1:${pTest}/v1/mcp/forward`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`,
        "x-openseo-caller": CALLER,
      },
      body: JSON.stringify({
        targetUrl: `https://mcp-test.example:${portA}/sse-ok`,
        expectedOrigin: "https://other.example",
        headers: { authorization: "Bearer must-not-leak" },
      }),
    });
    expect(cross.status).toBe(400);
    expect(cross.headers.get("x-sam-mcp-gateway-error")).toBe(
      "INVALID_ENDPOINT",
    );

    // Vector 11: TLS hostname mismatch & untrusted self-signed cert.
    await expect(
      gwFetch(`https://mcp-test.example:${portWrong}/sse-ok`, {
        method: "POST",
      }),
    ).rejects.toMatchObject({ code: "TLS_ERROR" });
    const noCaFetch = createPinnedGatewayFetch(buildConfig(pNoCa));
    await expect(
      noCaFetch(`https://mcp-test.example:${portA}/sse-ok`, { method: "POST" }),
    ).rejects.toMatchObject({ code: "TLS_ERROR" });
  });

  it("vectors 12-14: enforces gateway auth, caller allowlist, and blocks CONNECT/proxy-form/unknown routes", async () => {
    const gw = startGateway();
    const gwNoToken = startGateway({ token: "" });
    const [port, noTokPort] = await Promise.all([
      listen(gw),
      listen(gwNoToken),
    ]);

    expect(
      (
        await fetch(`http://127.0.0.1:${noTokPort}/v1/mcp/forward`, {
          method: "POST",
        })
      ).status,
    ).toBe(503);
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/v1/mcp/forward`, {
          method: "POST",
          headers: { "x-openseo-caller": CALLER },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/v1/mcp/forward`, {
          method: "POST",
          headers: {
            authorization: "Bearer wrong",
            "x-openseo-caller": CALLER,
          },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/v1/mcp/forward`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${TOKEN}`,
            "x-openseo-caller": "evil-caller",
          },
        })
      ).status,
    ).toBe(403);
    expect(await rawConnectRequest(port, "example.com:443")).toContain(
      "405 Method Not Allowed",
    );
    const proxyRes = await new Promise<string>((resolve, reject) => {
      const s = net.connect(port, "127.0.0.1", () => {
        s.write(
          "GET http://example.com/ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
        );
      });
      let out = "";
      s.on("data", (c) => {
        out += c.toString("utf8");
      });
      s.on("end", () => resolve(out));
      s.on("error", reject);
    });
    expect(proxyRes).toContain("400 Bad Request");
    expect((await fetch(`http://127.0.0.1:${port}/proxy`)).status).toBe(404);
  });

  it("vectors 15-17: enforces req/res caps, bounded SSE, oversized SSE, abort, and timeout", async () => {
    const up = createMcpUpstream(certs.leafA, "caps", []);
    const upPort = await listen(up);
    const gw = startGateway({ maxRequestBytes: 128, maxResponseBytes: 512 });
    const gwPort = await listen(gw);
    const gwFetch = createPinnedGatewayFetch(buildConfig(gwPort, 512));

    // Request too large.
    await expect(
      gwFetch(`https://mcp-test.example:${upPort}/sse-ok`, {
        method: "POST",
        body: "a".repeat(300),
      }),
    ).rejects.toMatchObject({ code: "EGRESS_BLOCKED" });
    // Response too large (declared content-length rejected before 200 headers).
    await expect(
      gwFetch(`https://mcp-test.example:${upPort}/oversized`, {
        method: "POST",
      }).then((r) => r.text()),
    ).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
    // Valid SSE delivery.
    const sse = await gwFetch(`https://mcp-test.example:${upPort}/sse-ok`, {
      method: "POST",
    });
    expect(sse.headers.get("content-type")).toBe("text/event-stream");
    expect(await sse.text()).toContain('data: {"ok":true}');
    // Oversized SSE rejected (mid-stream chunked overflow destroys stream).
    await expect(
      gwFetch(`https://mcp-test.example:${upPort}/sse-big`, {
        method: "POST",
      }).then((r) => r.text()),
    ).rejects.toThrow();
    // Caller cancellation.
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 50);
    await expect(
      gwFetch(`https://mcp-test.example:${upPort}/slow`, {
        method: "POST",
        signal: abort.signal,
      }),
    ).rejects.toThrow();
    // Timeout enforced by gateway.
    const timed = await fetch(`http://127.0.0.1:${gwPort}/v1/mcp/forward`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`,
        "x-openseo-caller": CALLER,
      },
      body: JSON.stringify({
        targetUrl: `https://mcp-test.example:${upPort}/slow`,
        method: "POST",
        timeoutMs: 120,
      }),
    });
    expect(timed.status).toBe(504);
    expect(timed.headers.get("x-sam-mcp-gateway-error")).toBe("TOTAL_TIMEOUT");
  });

  it("vectors 18-20: outage fail-closed + recovery, full MCP SDK session, parallel isolated origins & runtime policy", async () => {
    const hitsA: Array<{ method: string; url: string; auth?: string }> = [];
    const hitsB: Array<{ method: string; url: string; auth?: string }> = [];
    const upA = createMcpUpstream(certs.leafA, "site-a", hitsA);
    const upB = createMcpUpstream(certs.leafB, "site-b", hitsB);
    const [portA, portB] = await Promise.all([listen(upA), listen(upB)]);

    // Vector 18: outage → zero direct fallback, then recover.
    const deadGw = startGateway();
    const gwPort = await listen(deadGw);
    await closeServer(deadGw);
    activeServers.pop();
    const deadFetch = createPinnedGatewayFetch(buildConfig(gwPort));
    await expect(
      deadFetch(`https://mcp-test.example:${portA}/mcp`, { method: "POST" }),
    ).rejects.toBeInstanceOf(ExternalMcpEgressError);
    expect(hitsA).toHaveLength(0);

    const recovered = track(
      createGatewayServer({
        token: TOKEN,
        allowedCallers: [CALLER],
        allowInsecureHttpForTests: true,
        testPinnedLoopbackAddresses: new Set(["127.0.0.1"]),
        testCa: certs.caCert,
        lookup: async () => [{ address: "127.0.0.1", family: 4 }],
      }),
    );
    await new Promise<void>((resolve) =>
      recovered.listen(gwPort, "127.0.0.1", () => resolve()),
    );

    // Vector 19: Full MCP SDK lifecycle via pinned gateway config.
    const env = {
      SAM_EXTERNAL_MCP_ENABLED: "true",
      SAM_EXTERNAL_MCP_EGRESS_MODE: "pinned_gateway",
      SAM_MCP_GATEWAY_URL: `http://127.0.0.1:${gwPort}`,
      SAM_MCP_GATEWAY_TOKEN: TOKEN,
      SAM_MCP_GATEWAY_CALLER: CALLER,
    };
    expect(resolveExternalMcpGatewayConfig(env)).not.toBeNull();
    const transport = createSdkExternalMcpTransport({ env });
    const tools = await transport.listTools(
      mcpConfig(`https://mcp-test.example:${portA}/mcp`, "srv-a"),
      { authorization: "Bearer token-a" },
    );
    expect(tools.map((t) => t.name)).toEqual(["list-posts"]);
    expect(hitsA.some((h) => h.method === "DELETE")).toBe(true);

    // Vector 20: simultaneous isolated origins + runtime policy check.
    const [resA, resB] = await Promise.all([
      transport.callTool(
        mcpConfig(`https://mcp-test.example:${portA}/mcp`, "srv-a"),
        { authorization: "Bearer secret-a" },
        "list-posts",
        {},
        undefined,
        "read",
      ),
      transport.callTool(
        mcpConfig(`https://mcp-b.example:${portB}/mcp`, "srv-b"),
        { authorization: "Bearer secret-b" },
        "list-posts",
        {},
        undefined,
        "read",
      ),
    ]);
    expect(JSON.stringify(resA)).toContain("site-a:Bearer secret-a");
    expect(JSON.stringify(resA)).not.toContain("secret-b");
    expect(JSON.stringify(resB)).toContain("site-b:Bearer secret-b");
    expect(JSON.stringify(resB)).not.toContain("secret-a");

    expect(
      resolveExternalMcpRuntimePolicy({
        SAM_EXTERNAL_MCP_ENABLED: "true",
        SAM_EXTERNAL_MCP_EGRESS_MODE: "workers_platform_https_only",
        AUTH_MODE: "local_noauth",
      }),
    ).toMatchObject({ allowed: false, runtime: "self_hosted_docker" });
  });
});
