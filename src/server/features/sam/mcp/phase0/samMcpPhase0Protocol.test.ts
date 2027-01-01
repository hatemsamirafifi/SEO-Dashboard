// Phase 0: Standards-compliant Streamable HTTP MCP protocol interoperability suite.
// Uses the installed @modelcontextprotocol/sdk (1.29.0) Client and
// StreamableHTTPClientTransport against a real local Node HTTP server backed
// by WebStandardStreamableHTTPServerTransport (JSON mode + SSE mode).

import http from "node:http";
import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

type TestMcpServerOptions = {
  enableJsonResponse: boolean;
  requiredBearer?: string;
  forbidSessionAfterCalls?: number;
  toolsCount?: number;
  slowToolMs?: number;
  malformedBodyOnCall?: boolean;
  dropSessionOnce?: boolean;
};

type RunningServer = {
  url: URL;
  close: () => Promise<void>;
  observed: {
    headers: Array<{
      method: string;
      sessionId: string | null;
      proto: string | null;
      auth: string | null;
    }>;
    initializedSessions: string[];
    closedSessions: string[];
  };
};

async function startControlledMcpServer(
  opts: TestMcpServerOptions,
): Promise<RunningServer> {
  const sessions = new Map<
    string,
    { server: McpServer; transport: WebStandardStreamableHTTPServerTransport }
  >();
  const observed: RunningServer["observed"] = {
    headers: [],
    initializedSessions: [],
    closedSessions: [],
  };
  let droppedOnce = false;

  const createSession = () => {
    const server = new McpServer({
      name: "phase0-controlled-mcp",
      version: "1.0.0",
    });

    server.registerTool(
      "seo_echo_checked",
      {
        title: "Echo Checked",
        description: "Validated read tool returning structuredContent.",
        inputSchema: {
          query: z.string().min(1).max(64),
          limit: z.number().int().min(1).max(10).default(3),
        },
        outputSchema: {
          echoed: z.string(),
          limit: z.number().int(),
        },
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
      async ({ query, limit }) => ({
        content: [
          { type: "text", text: JSON.stringify({ echoed: query, limit }) },
        ],
        structuredContent: { echoed: query, limit },
      }),
    );

    server.registerTool(
      "seo_error_result",
      {
        title: "Error Result",
        description: "Returns MCP result-level isError: true.",
        inputSchema: { reason: z.string().optional() },
      },
      async ({ reason }) => ({
        isError: true,
        content: [{ type: "text", text: reason ?? "remote tool error" }],
      }),
    );

    server.registerTool(
      "seo_slow_read",
      {
        title: "Slow Read",
        description: "Waits before responding to test timeout/abort.",
        inputSchema: { ms: z.number().int().min(0).max(10_000).optional() },
      },
      async ({ ms }, extra) => {
        const waitMs = ms ?? opts.slowToolMs ?? 500;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, waitMs);
          extra.signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          });
        });
        return { content: [{ type: "text", text: `completed:${waitMs}` }] };
      },
    );

    const extraCount = opts.toolsCount ?? 0;
    for (let i = 0; i < extraCount; i += 1) {
      server.registerTool(
        `seo_page_item_${i}`,
        { description: `Generated tool ${i}`, inputSchema: {} },
        async () => ({ content: [{ type: "text", text: `item:${i}` }] }),
      );
    }

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      enableJsonResponse: opts.enableJsonResponse,
      onsessioninitialized: (sid) => {
        observed.initializedSessions.push(sid);
        sessions.set(sid, { server, transport });
      },
      onsessionclosed: (sid) => {
        observed.closedSessions.push(sid);
        sessions.delete(sid);
      },
    });
    return { server, transport };
  };

  const httpServer = http.createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const sessionId =
      typeof req.headers["mcp-session-id"] === "string"
        ? req.headers["mcp-session-id"]
        : null;
    const proto =
      typeof req.headers["mcp-protocol-version"] === "string"
        ? req.headers["mcp-protocol-version"]
        : null;
    const auth =
      typeof req.headers.authorization === "string"
        ? req.headers.authorization
        : null;
    observed.headers.push({ method, sessionId, proto, auth });

    if (opts.requiredBearer) {
      if (!auth) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (auth !== `Bearer ${opts.requiredBearer}`) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "forbidden" }));
        return;
      }
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString("utf8");

    if (
      opts.malformedBodyOnCall &&
      method === "POST" &&
      rawBody.includes('"tools/call"')
    ) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{not valid json-rpc");
      return;
    }

    if (
      opts.dropSessionOnce &&
      !droppedOnce &&
      sessionId &&
      method === "POST" &&
      rawBody.includes('"tools/call"')
    ) {
      droppedOnce = true;
      sessions.delete(sessionId);
      res.writeHead(404, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          error: { code: -32001, message: "Session not found" },
          id: null,
        }),
      );
      return;
    }

    const fullUrl = `http://127.0.0.1:${(httpServer.address() as { port: number }).port}/mcp`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }
    const webReq = new Request(fullUrl, {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : rawBody,
    });

    try {
      let webRes: Response;
      if (sessionId) {
        const existing = sessions.get(sessionId);
        if (!existing) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              error: { code: -32001, message: "Session not found" },
              id: null,
            }),
          );
          return;
        }
        webRes = await existing.transport.handleRequest(webReq);
      } else {
        const created = createSession();
        await created.server.connect(created.transport);
        webRes = await created.transport.handleRequest(webReq);
      }

      const outHeaders: Record<string, string> = {};
      webRes.headers.forEach((value, key) => {
        outHeaders[key] = value;
      });
      res.writeHead(webRes.status, outHeaders);
      if (!webRes.body) {
        res.end();
        return;
      }
      const reader = webRes.body.getReader();
      req.on("close", () => {
        void reader.cancel().catch(() => undefined);
      });
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        res.write(value);
      }
      res.end();
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
      }
      res.end(
        JSON.stringify({
          error: error instanceof Error ? error.message : "server_error",
        }),
      );
    }
  });

  await new Promise<void>((resolve) =>
    httpServer.listen(0, "127.0.0.1", resolve),
  );
  const address = httpServer.address() as { port: number };
  return {
    url: new URL(`http://127.0.0.1:${address.port}/mcp`),
    observed,
    close: async () => {
      for (const s of sessions.values()) {
        await s.transport.close().catch(() => undefined);
      }
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

describe("Phase 0 — Controlled Streamable HTTP MCP Protocol Conformance", () => {
  const servers: RunningServer[] = [];
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
  });

  it("negotiates initialize, protocol version, initialized notification, session ID, capabilities, JSON tools/call, and schema validation", async () => {
    const srv = await startControlledMcpServer({ enableJsonResponse: true });
    servers.push(srv);

    const client = new Client({ name: "sam-phase0-probe", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(srv.url);
    await client.connect(transport);

    expect(transport.sessionId).toBeTruthy();
    expect(srv.observed.initializedSessions).toContain(transport.sessionId);
    expect(client.getServerCapabilities()?.tools).toBeDefined();

    // Confirm initialize -> notifications/initialized -> subsequent request headers
    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name)).toContain("seo_echo_checked");
    expect(
      srv.observed.headers.some((h) => h.proto === LATEST_PROTOCOL_VERSION),
    ).toBe(true);
    expect(
      srv.observed.headers.some(
        (h) => h.method === "POST" && h.sessionId === transport.sessionId,
      ),
    ).toBe(true);

    // Valid call with structuredContent output validation
    const okResult = await client.callTool({
      name: "seo_echo_checked",
      arguments: { query: "wordpress seo", limit: 2 },
    });
    expect(okResult.isError).not.toBe(true);
    expect(okResult.structuredContent).toEqual({
      echoed: "wordpress seo",
      limit: 2,
    });

    // Invalid input schema call MUST be rejected (isError: true by McpServer)
    const badResult = await client.callTool({
      name: "seo_echo_checked",
      arguments: { query: "", limit: 999 },
    });
    expect(badResult.isError).toBe(true);

    // Explicit MCP result-level isError: true MUST NOT look like success
    const remoteErr = await client.callTool({
      name: "seo_error_result",
      arguments: { reason: "simulated failure" },
    });
    expect(remoteErr.isError).toBe(true);

    const sid = transport.sessionId!;
    await transport.terminateSession();
    await client.close();
    expect(srv.observed.closedSessions).toContain(sid);
  });

  it("handles Streamable HTTP SSE-formatted responses (text/event-stream)", async () => {
    const srv = await startControlledMcpServer({ enableJsonResponse: false });
    servers.push(srv);

    const contentTypes: string[] = [];
    const client = new Client({ name: "sam-phase0-sse", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(srv.url, {
      fetch: async (url, init) => {
        const res = await fetch(url, init);
        contentTypes.push(res.headers.get("content-type") ?? "");
        return res;
      },
    });
    await client.connect(transport);
    const out = await client.callTool({
      name: "seo_echo_checked",
      arguments: { query: "sse mode", limit: 1 },
    });
    expect(contentTypes.some((ct) => ct.includes("text/event-stream"))).toBe(
      true,
    );
    expect(out.structuredContent).toEqual({ echoed: "sse mode", limit: 1 });
    await client.close();
  });

  it("handles cancellation (AbortSignal) and timeouts cleanly", async () => {
    const srv = await startControlledMcpServer({
      enableJsonResponse: true,
      slowToolMs: 2_000,
    });
    servers.push(srv);

    const client = new Client({ name: "sam-phase0-timeout", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(srv.url);
    await client.connect(transport);

    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error("user_cancelled")), 80);
    await expect(
      client.callTool(
        { name: "seo_slow_read", arguments: { ms: 2_000 } },
        undefined,
        { signal: ac.signal },
      ),
    ).rejects.toThrow();

    await expect(
      client.callTool(
        { name: "seo_slow_read", arguments: { ms: 2_000 } },
        undefined,
        { timeout: 100 },
      ),
    ).rejects.toThrow();

    await client.close();
  });

  it("recovers from session expiration (404) by reinitializing a fresh session", async () => {
    const srv = await startControlledMcpServer({
      enableJsonResponse: true,
      dropSessionOnce: true,
    });
    servers.push(srv);

    const c1 = new Client({ name: "sam-phase0-reinit", version: "0.1.0" });
    const t1 = new StreamableHTTPClientTransport(srv.url);
    await c1.connect(t1);
    const firstSession = t1.sessionId;
    await expect(
      c1.callTool({ name: "seo_echo_checked", arguments: { query: "before" } }),
    ).rejects.toBeInstanceOf(StreamableHTTPError);
    await c1.close();

    // Reinitialize fresh client + transport
    const c2 = new Client({ name: "sam-phase0-reinit", version: "0.1.0" });
    const t2 = new StreamableHTTPClientTransport(srv.url);
    await c2.connect(t2);
    expect(t2.sessionId).not.toBe(firstSession);
    const ok = await c2.callTool({
      name: "seo_echo_checked",
      arguments: { query: "after" },
    });
    expect(ok.structuredContent).toEqual({ echoed: "after", limit: 3 });
    await c2.close();
  });

  it("surfaces 401 Unauthorized, 403 Forbidden, and malformed JSON-RPC responses", async () => {
    const srv = await startControlledMcpServer({
      enableJsonResponse: true,
      requiredBearer: "valid-phase0-token",
      malformedBodyOnCall: true,
    });
    servers.push(srv);

    // 401 missing auth
    const unauth = new Client({ name: "sam-401", version: "0.1.0" });
    await expect(
      unauth.connect(new StreamableHTTPClientTransport(srv.url)),
    ).rejects.toMatchObject({ code: 401 });

    // 403 wrong token
    const forbidden = new Client({ name: "sam-403", version: "0.1.0" });
    await expect(
      forbidden.connect(
        new StreamableHTTPClientTransport(srv.url, {
          requestInit: { headers: { authorization: "Bearer wrong-token" } },
        }),
      ),
    ).rejects.toMatchObject({ code: 403 });

    // Valid token -> malformed JSON-RPC response on tools/call rejected
    const authed = new Client({ name: "sam-malformed", version: "0.1.0" });
    await authed.connect(
      new StreamableHTTPClientTransport(srv.url, {
        requestInit: {
          headers: { authorization: "Bearer valid-phase0-token" },
        },
      }),
    );
    await expect(
      authed.callTool({ name: "seo_echo_checked", arguments: { query: "x" } }),
    ).rejects.toThrow();
    await authed.close();
  });

  it("supports paginated tools/list cursor loop against a standards-compliant MCP endpoint", async () => {
    let calls = 0;
    const srv = http.createServer(async (req, res) => {
      if (req.method === "GET") {
        res.writeHead(405, { "content-type": "application/json" });
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        res.writeHead(202);
        res.end();
        return;
      }
      const body = JSON.parse(raw) as {
        id?: number;
        method?: string;
        params?: { cursor?: string };
      };
      calls += 1;
      if (body.method === "initialize") {
        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": "cursor-test-session",
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: LATEST_PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: { name: "cursor-server", version: "1.0.0" },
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
        const cursor = body.params?.cursor;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: !cursor
              ? {
                  tools: [
                    { name: "page1_tool", inputSchema: { type: "object" } },
                  ],
                  nextCursor: "page-2",
                }
              : {
                  tools: [
                    { name: "page2_tool", inputSchema: { type: "object" } },
                  ],
                },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as { port: number }).port;
    try {
      const client = new Client({ name: "sam-pagination", version: "0.1.0" });
      await client.connect(
        new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${port}/mcp`),
        ),
      );
      const collected: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        collected.push(...page.tools.map((t) => t.name));
        cursor = page.nextCursor;
      } while (cursor);
      expect(collected).toEqual(["page1_tool", "page2_tool"]);
      expect(calls).toBe(4); // initialize + initialized + 2 tools/list pages
      await client.close();
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
