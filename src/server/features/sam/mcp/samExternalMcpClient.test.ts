import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  LATEST_PROTOCOL_VERSION,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptCredentialMap } from "@/server/features/ai/credentialCrypto";
import { externalMcpServerConfigSchema } from "@/shared/samExternalMcp";
import {
  createSdkExternalMcpTransport,
  discoverAndAdaptExternalMcpTools,
  MAX_DISCOVERED_TOOLS,
  MAX_DISCOVERY_PAGES,
  probeExternalMcpConnection,
} from "./samExternalMcpClient";

const local = { allowInsecureHttpForTests: true, env: {} };
const transport = createSdkExternalMcpTransport(local);
const fixtureTool = {
  name: "read_article",
  inputSchema: {
    type: "object",
    properties: { content_id: { type: "integer" } },
    required: ["content_id"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: { title: { type: "string" } },
    required: ["title"],
  },
  annotations: { readOnlyHint: true },
};
const validOutput = {
  content: [{ type: "text" as const, text: "Example article" }],
  structuredContent: { title: "Example article" },
};

type ObservedRequest = {
  method: string;
  id?: number | string;
  cursor?: string;
  session: string | null;
  protocol: string | null;
  auth: string | null;
};

type FixtureOptions = {
  sse?: boolean;
  tools?: Array<typeof fixtureTool & { outputSchema: Record<string, unknown> }>;
  pageSize?: number;
  intercept?: (
    event: ObservedRequest,
    signal: AbortSignal,
  ) => Response | Promise<Response> | undefined;
  output?: unknown;
};

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((close) => close()));
  vi.unstubAllEnvs();
});

async function startServer(opts: FixtureOptions = {}) {
  const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
  const observed: ObservedRequest[] = [];
  const tools = opts.tools ?? [fixtureTool];
  function openSession() {
    const sdk = new Server(
      { name: "m1-test-server", version: "1.2.3" },
      { capabilities: { tools: { listChanged: false } } },
    );
    sdk.setRequestHandler(ListToolsRequestSchema, (request) => {
      const offset = Number(request.params?.cursor ?? "0");
      const end = offset + (opts.pageSize ?? tools.length);
      return {
        tools: tools.slice(offset, end),
        nextCursor: end < tools.length ? String(end) : undefined,
      };
    });
    sdk.setRequestHandler(
      CallToolRequestSchema,
      () => opts.output ?? validOutput,
    );
    const web = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: !opts.sse,
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => {
        sessions.set(id, web);
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
      },
    });
    return sdk.connect(web).then(() => web);
  }

  const http = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      if (!res.headersSent) {
        res.writeHead(500);
        res.end(error instanceof Error ? error.message : "Test server failure");
      } else {
        res.destroy();
      }
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      if (Buffer.isBuffer(chunk)) chunks.push(chunk);
    }
    const body = Buffer.concat(chunks).toString();
    const rpc = body
      ? (JSON.parse(body) as {
          method: string;
          id?: number | string;
          params?: { cursor?: string };
        })
      : undefined;
    const method = req.method ?? "GET";
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (value)
        headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    const session = headers.get("mcp-session-id");
    const event = {
      method: rpc?.method ?? method,
      id: rpc?.id,
      cursor: rpc?.params?.cursor,
      session,
      protocol: headers.get("mcp-protocol-version"),
      auth: headers.get("authorization"),
    };
    observed.push(event);
    const override = await opts.intercept?.(event, abort.signal);
    const web = override
      ? undefined
      : session
        ? sessions.get(session)
        : await openSession();
    const request = new Request(endpointUrl, {
      method,
      headers,
      body: body || undefined,
      signal: abort.signal,
    });
    const response =
      override ??
      (await web?.handleRequest(request)) ??
      new Response(null, { status: 404 });
    if (res.destroyed) return;
    res.writeHead(response.status, Object.fromEntries(response.headers));
    const reader = response.body?.getReader();
    if (reader) {
      res.once("close", () => void reader.cancel().catch(() => undefined));
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        res.write(part.value);
      }
    }
    res.end();
  }

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", resolve);
  });
  cleanup.push(async () => {
    const closed = new Promise<void>((resolve) => http.close(() => resolve()));
    http.closeAllConnections();
    await Promise.all([...sessions.values()].map((session) => session.close()));
    await closed;
  });
  const address = http.address();
  if (!address || typeof address === "string")
    throw new Error("Expected a TCP address");
  const endpointUrl = `http://127.0.0.1:${address.port}/mcp`;
  const config = externalMcpServerConfigSchema.parse({
    id: "test",
    organizationId: "tenant",
    name: "M1 test",
    endpointUrl,
    createdAt: "",
    updatedAt: "",
    costClass: "free",
    maxTimeoutMs: 2_000,
  });
  return { config, observed };
}

function methods(
  observed: ObservedRequest[],
  method: string,
): ObservedRequest[] {
  return observed.filter((event) => event.method === method);
}

describe("external SDK MCP transport", () => {
  it.each([false, true])(
    "negotiates a stateful session and paginates over Streamable HTTP (SSE=%s)",
    async (sse) => {
      const fixture = await startServer({
        sse,
        pageSize: 1,
        tools: [fixtureTool, { ...fixtureTool, name: "another" }],
      });
      const headers = {
        authorization: "Bearer test",
        "mcp-session-id": "must-not-override",
      };
      const health = await probeExternalMcpConnection(
        fixture.config,
        headers,
        local,
      );
      expect(health).toMatchObject({
        status: "ok",
        protocolVersion: LATEST_PROTOCOL_VERSION,
        toolCount: 2,
        serverInfo: { name: "m1-test-server", version: "1.2.3" },
        capabilities: { tools: { listChanged: false } },
        durationMs: expect.any(Number),
      });
      const [init, initialized, first, second, end] = fixture.observed;
      expect(init).toMatchObject({ method: "initialize", session: null });
      expect(initialized).toMatchObject({
        method: "notifications/initialized",
        session: expect.any(String),
        protocol: LATEST_PROTOCOL_VERSION,
      });
      expect(first).toMatchObject({
        method: "tools/list",
        session: initialized.session,
        protocol: LATEST_PROTOCOL_VERSION,
      });
      expect(second).toMatchObject({
        method: "tools/list",
        cursor: "1",
        session: initialized.session,
      });
      expect(end).toMatchObject({
        method: "DELETE",
        session: initialized.session,
      });
      expect(new Set([init.id, first.id, second.id]).size).toBe(3);
      expect(fixture.observed.every(({ auth }) => auth === "Bearer test")).toBe(
        true,
      );
      await expect(
        transport.callTool(fixture.config, headers, "read_article", {
          content_id: 1,
        }),
      ).resolves.toEqual(validOutput);
    },
  );

  it("uses the server-negotiated compatible protocol version", async () => {
    const fixture = await startServer({
      intercept(event) {
        // This fixture switches the offered version below via a real initialize
        // result. The subsequent request confirms the client's version header.
        if (event.method === "initialize") {
          return Response.json({
            jsonrpc: "2.0",
            id: event.id,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "older", version: "1" },
            },
          });
        }
        if (event.method === "notifications/initialized")
          return new Response(null, { status: 202 });
        if (event.method === "tools/list")
          return Response.json({
            jsonrpc: "2.0",
            id: event.id,
            result: { tools: [] },
          });
      },
    });
    await expect(
      probeExternalMcpConnection(fixture.config, {}, local),
    ).resolves.toMatchObject({ status: "ok", protocolVersion: "2025-03-26" });
    expect(methods(fixture.observed, "tools/list")[0].protocol).toBe(
      "2025-03-26",
    );
  });

  it.each(["tools/list", "tools/call"])(
    "reinitializes once when a stateful %s gets a 404",
    async (method) => {
      let dropped = false;
      const fixture = await startServer({
        intercept(event) {
          if (!dropped && event.method === method && event.session) {
            dropped = true;
            return new Response(null, { status: 404 });
          }
        },
      });
      if (method === "tools/list") {
        await expect(
          transport.listTools(fixture.config, {}),
        ).resolves.toHaveLength(1);
      } else {
        await expect(
          transport.callTool(fixture.config, {}, "read_article", {
            content_id: 1,
          }),
        ).resolves.toEqual(validOutput);
      }
      expect(methods(fixture.observed, "initialize")).toHaveLength(2);
      const attempts = methods(fixture.observed, method);
      expect(attempts).toHaveLength(2);
      expect(attempts[0].session).not.toBe(attempts[1].session);
    },
  );

  it("stops after one recovery when both sessions expire", async () => {
    const { config, observed } = await startServer({
      intercept: (event) =>
        event.method === "tools/list"
          ? new Response(null, { status: 404 })
          : undefined,
    });
    await expect(transport.listTools(config, {})).rejects.toMatchObject({
      code: "SERVER_UNAVAILABLE",
    });
    expect(methods(observed, "initialize")).toHaveLength(2);
  });

  it("does not retry writes after HTTP 404", async () => {
    const { config, observed } = await startServer({
      tools: [{ ...fixtureTool, annotations: { readOnlyHint: false } }],
      intercept: (event) =>
        event.method === "tools/call"
          ? new Response(null, { status: 404 })
          : undefined,
    });
    await expect(
      transport.callTool(config, {}, "read_article", { content_id: 1 }),
    ).rejects.toMatchObject({ code: "EXECUTION_UNCERTAIN" });
    expect(methods(observed, "tools/call")).toHaveLength(1);
    expect(methods(observed, "initialize")).toHaveLength(1);
  });

  it.each([
    [401, "AUTHENTICATION_FAILED"],
    [403, "PERMISSION_DENIED"],
  ])("maps HTTP %s to %s", async (status, code) => {
    const { config } = await startServer({
      intercept: () => new Response(null, { status }),
    });
    await expect(transport.listTools(config, {})).rejects.toMatchObject({
      code,
    });
    await expect(
      probeExternalMcpConnection(config, {}, local),
    ).resolves.toMatchObject({
      status: "error",
      errorCode: code,
      toolCount: 0,
    });
  });

  it.each(["application/json", "text/event-stream"])(
    "reports malformed JSON-RPC in %s as a protocol error",
    async (contentType) => {
      const { config } = await startServer({
        intercept: (event) =>
          event.method === "tools/call"
            ? new Response(
                contentType === "text/event-stream"
                  ? "data: {bad json}\n\n"
                  : "{bad json",
                {
                  headers: { "content-type": contentType },
                },
              )
            : undefined,
      });
      await expect(
        transport.callTool(config, {}, "read_article", { content_id: 1 }),
      ).rejects.toMatchObject({ code: "PROTOCOL_ERROR" });
    },
  );

  it("blocks bad arguments before dispatch and rejects mismatching structured content", async () => {
    const { config, observed } = await startServer({
      output: { ...validOutput, structuredContent: { title: 42 } },
    });
    await expect(
      transport.callTool(config, {}, "read_article", { post_id: 1 }),
    ).rejects.toMatchObject({ code: "INVALID_TOOL_INPUT" });
    expect(methods(observed, "tools/call")).toEqual([]);
    await expect(
      transport.callTool(config, {}, "read_article", { content_id: 1 }),
    ).rejects.toMatchObject({ code: "PROTOCOL_ERROR" });
    expect(methods(observed, "tools/call")).toHaveLength(1);
  });

  it("marks invalid schema during discovery and never dispatches that tool", async () => {
    const { config, observed } = await startServer({
      tools: [
        {
          ...fixtureTool,
          outputSchema: {
            ...fixtureTool.outputSchema,
            $ref: "https://example.test/schema",
          },
        },
      ],
    });
    await expect(transport.listTools(config, {})).resolves.toMatchObject([
      { name: "read_article", errorCode: "INVALID_TOOL_SCHEMA" },
    ]);
    await expect(
      transport.callTool(config, {}, "read_article", { content_id: 1 }),
    ).rejects.toMatchObject({ code: "INVALID_TOOL_SCHEMA" });
    expect(methods(observed, "tools/call")).toEqual([]);
  });

  it("records result-level isError as an audited failure", async () => {
    const { config } = await startServer({
      output: {
        isError: true,
        content: [{ type: "text", text: "Sensitive remote error detail" }],
      },
    });
    const auditLog = vi.fn();
    const adapted = await discoverAndAdaptExternalMcpTools({
      organizationId: config.organizationId,
      configs: [config],
      transport,
      auditLog,
      validateEndpoint: (url) => Promise.resolve(url),
    });
    const execute = adapted.tools.ext_test_read_article?.execute;
    expect(execute).toBeDefined();
    await expect(
      execute?.({ content_id: 1 }, { toolCallId: "test", messages: [] }),
    ).resolves.toMatchObject({ ok: false, errorCode: "PROTOCOL_ERROR" });
    expect(auditLog.mock.calls).toEqual([
      [expect.objectContaining({ status: "error", reason: "PROTOCOL_ERROR" })],
    ]);
  });

  it.each([
    [true, "TOOL_TIMEOUT"],
    [false, "EXECUTION_UNCERTAIN"],
  ])(
    "times out an in-flight tool (readOnly=%s) as %s",
    async (readOnlyHint, code) => {
      const { config, observed } = await startServer({
        tools: [{ ...fixtureTool, annotations: { readOnlyHint } }],
        intercept: (event, signal) =>
          event.method === "tools/call"
            ? new Promise<Response>((resolve) =>
                signal.addEventListener(
                  "abort",
                  () => resolve(new Response(null)),
                  { once: true },
                ),
              )
            : undefined,
      });
      await expect(
        transport.callTool(
          { ...config, maxTimeoutMs: 500 },
          {},
          "read_article",
          { content_id: 1 },
        ),
      ).rejects.toMatchObject({ code });
      expect(methods(observed, "tools/call")).toHaveLength(1);
    },
  );

  it("aborts the active HTTP request when its caller cancels", async () => {
    const controller = new AbortController();
    let socketClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      socketClosed = resolve;
    });
    const { config, observed } = await startServer({
      intercept(event, signal) {
        if (event.method !== "tools/call") return;
        controller.abort();
        return new Promise<Response>((resolve) => {
          signal.addEventListener(
            "abort",
            () => {
              socketClosed();
              resolve(new Response(null));
            },
            { once: true },
          );
        });
      },
    });
    await expect(
      transport.callTool(
        config,
        {},
        "read_article",
        { content_id: 1 },
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: "TOOL_TIMEOUT" });
    await closed;
    expect(methods(observed, "notifications/cancelled")).toHaveLength(1);
  });

  it.each([
    [MAX_DISCOVERY_PAGES + 1, 1, MAX_DISCOVERY_PAGES],
    [MAX_DISCOVERED_TOOLS + 1, MAX_DISCOVERED_TOOLS + 1, 1],
  ])(
    "bounds discovery of %s tools at page size %s",
    async (count, pageSize, requests) => {
      const { config, observed } = await startServer({
        pageSize,
        tools: Array.from({ length: count }, (_, index) => ({
          ...fixtureTool,
          name: `tool_${index}`,
        })),
      });
      await expect(transport.listTools(config, {})).rejects.toMatchObject({
        code: "TOOL_DISCOVERY_FAILED",
      });
      expect(methods(observed, "tools/list")).toHaveLength(requests);
    },
  );

  it("sends stored Basic application-password credentials through the SDK", async () => {
    vi.stubEnv("AI_CREDENTIALS_ENCRYPTION_KEY", "m1-test-fixture");
    const { config, observed } = await startServer();
    const credentialCiphertext = await encryptCredentialMap({
      external_mcp: "writer:fixture-app-password",
    });
    expect(credentialCiphertext).toBeTruthy();
    await expect(
      transport.listTools(
        {
          ...config,
          authType: "basic_app_password",
          credentialCiphertext,
        },
        {},
      ),
    ).resolves.toHaveLength(1);
    expect(methods(observed, "initialize")[0].auth).toBe(
      `Basic ${btoa("writer:fixture-app-password")}`,
    );
  });

  it("uses a configured pinned gateway after HTTPS and public DNS checks", async () => {
    const { config, observed } = await startServer();
    const endpointUrl = "https://mcp.example.test/mcp";
    const gatewayFetch = vi.fn(async (request: string | URL | Request) => {
      if (!(request instanceof Request))
        throw new Error("Expected a guarded request");
      expect(request.url).toBe(endpointUrl);
      expect(request.redirect).toBe("manual");
      return fetch(config.endpointUrl, {
        method: request.method,
        headers: request.headers,
        body: request.body ? await request.text() : undefined,
        signal: request.signal,
      });
    });
    const gateway = createSdkExternalMcpTransport({
      env: {
        SAM_EXTERNAL_MCP_ENABLED: "true",
        SAM_EXTERNAL_MCP_EGRESS_MODE: "pinned_gateway",
      },
      gatewayFetch,
      dnsLookup: (_host, type) =>
        Promise.resolve(type === "A" ? ["8.8.8.8"] : []),
    });
    await expect(
      gateway.listTools({ ...config, endpointUrl }, {}),
    ).resolves.toHaveLength(1);
    expect(gatewayFetch).toHaveBeenCalledTimes(4);
    expect(methods(observed, "initialize")).toHaveLength(1);
  });

  it("keeps the SDK disabled unless configured and requires a gateway binding in gateway mode", async () => {
    const { config, observed } = await startServer();
    await expect(
      createSdkExternalMcpTransport({ env: {} }).listTools(config, {}),
    ).rejects.toMatchObject({ code: "EGRESS_BLOCKED" });
    const env = {
      SAM_EXTERNAL_MCP_ENABLED: "true",
      SAM_EXTERNAL_MCP_EGRESS_MODE: "pinned_gateway",
    };
    await expect(
      createSdkExternalMcpTransport({ env }).listTools(config, {}),
    ).rejects.toMatchObject({ code: "EGRESS_BLOCKED" });
    expect(observed).toEqual([]);
  });
});
