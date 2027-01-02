import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createExternalMcpFetch,
  resolveExternalMcpEgressPolicy,
} from "./samExternalMcpEgress";

const endpoint = "https://mcp.example.test/tools";
const publicDns = (_hostname: string, type: string) =>
  Promise.resolve(type === "A" ? ["8.8.8.8"] : []);
const options = {
  validatedEndpointUrl: endpoint,
  timeoutMs: 2_000,
  dnsLookup: publicDns,
};

describe("external MCP egress", () => {
  it("requires explicit enablement and a recognized egress mode", () => {
    const disabled = { enabled: false, mode: "disabled" };
    expect(resolveExternalMcpEgressPolicy({})).toEqual(disabled);
    expect(
      resolveExternalMcpEgressPolicy({ SAM_EXTERNAL_MCP_ENABLED: "true" }),
    ).toEqual(disabled);
    expect(
      resolveExternalMcpEgressPolicy({
        SAM_EXTERNAL_MCP_EGRESS_MODE: "pinned_gateway",
      }),
    ).toEqual(disabled);
    expect(
      resolveExternalMcpEgressPolicy({
        SAM_EXTERNAL_MCP_ENABLED: "true",
        SAM_EXTERNAL_MCP_EGRESS_MODE: "unknown",
      }),
    ).toEqual(disabled);
    expect(
      resolveExternalMcpEgressPolicy({
        SAM_EXTERNAL_MCP_ENABLED: "true",
        SAM_EXTERNAL_MCP_EGRESS_MODE: "workers_platform_https_only",
      }),
    ).toEqual({ enabled: true, mode: "workers_platform_https_only" });
  });

  it("requires HTTPS unless the test caller explicitly allows HTTP", async () => {
    const validatedEndpointUrl = "http://mcp.example.test/tools";
    expect(() =>
      createExternalMcpFetch({ ...options, validatedEndpointUrl }),
    ).toThrow(expect.objectContaining({ code: "INVALID_ENDPOINT" }));
    const fetch = vi.fn(() => Promise.resolve(new Response("ok")));
    const guarded = createExternalMcpFetch({
      ...options,
      validatedEndpointUrl,
      fetch,
      allowInsecureHttpForTests: true,
    });
    await expect(guarded(validatedEndpointUrl)).resolves.toHaveProperty(
      "status",
      200,
    );
  });

  it.each([
    () => Promise.resolve([]),
    () => Promise.reject(new Error("lookup failed")),
  ])(
    "fails closed before dialing if DNS cannot supply a public destination",
    async (dnsLookup) => {
      const fetch = vi.fn();
      const guarded = createExternalMcpFetch({ ...options, dnsLookup, fetch });
      await expect(guarded(endpoint)).rejects.toMatchObject({
        code: "EGRESS_BLOCKED",
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("rejects another origin before sending any credentials", async () => {
    const fetch = vi.fn();
    const dnsLookup = vi.fn(publicDns);
    const guarded = createExternalMcpFetch({ ...options, fetch, dnsLookup });
    await expect(
      guarded(
        new Request("https://other.example.test/tools", {
          headers: {
            authorization: "Bearer fixture",
            cookie: "fixture=yes",
            "x-key": "fixture",
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "EGRESS_BLOCKED" });
    expect(fetch).not.toHaveBeenCalled();
    expect(dnsLookup).not.toHaveBeenCalled();
  });

  it("forces manual redirects and cancels the response without forwarding credentials", async () => {
    const cancel = vi.fn();
    const fetch = vi.fn((input: string | URL | Request) => {
      if (!(input instanceof Request))
        throw new Error("Expected a guarded Request");
      const request = input;
      expect(request.redirect).toBe("manual");
      expect(request.headers.get("authorization")).toBe("Bearer fixture");
      expect(request.headers.get("x-key")).toBe("fixture");
      return Promise.resolve(
        new Response(new ReadableStream({ cancel }), {
          status: 307,
          headers: { location: "https://other.example.test/tools" },
        }),
      );
    });
    const guarded = createExternalMcpFetch({ ...options, fetch });
    await expect(
      guarded(endpoint, {
        redirect: "follow",
        headers: { authorization: "Bearer fixture", "x-key": "fixture" },
      }),
    ).rejects.toMatchObject({ code: "REDIRECT_BLOCKED" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cancels a streaming response above 1 MB before reading the rest", async () => {
    const cancel = vi.fn();
    const pull = vi.fn(
      (controller: ReadableStreamDefaultController<Uint8Array>) => {
        controller.enqueue(new Uint8Array(250_001));
      },
    );
    const response = new Response(
      new ReadableStream({ pull, cancel }, { highWaterMark: 0 }),
    );
    const guarded = createExternalMcpFetch({
      ...options,
      fetch: () => Promise.resolve(response),
    });
    await expect(guarded(endpoint)).rejects.toMatchObject({
      code: "RESPONSE_TOO_LARGE",
    });
    expect(pull).toHaveBeenCalledTimes(4);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("preserves status and headers with a bounded, reconstructed body", async () => {
    const guarded = createExternalMcpFetch({
      ...options,
      maxResponseBytes: 4,
      fetch: () =>
        Promise.resolve(
          new Response("éé", {
            status: 201,
            headers: {
              "content-length": "100",
              "mcp-session-id": "test-session",
            },
          }),
        ),
    });
    const response = await guarded(endpoint);
    expect(response.status).toBe(201);
    expect(response.headers.get("mcp-session-id")).toBe("test-session");
    expect(response.headers.has("content-length")).toBe(false);
    await expect(response.text()).resolves.toBe("éé");
  });

  it("applies the timeout while reading the body and cancels a stalled stream", async () => {
    const cancel = vi.fn();
    const guarded = createExternalMcpFetch({
      ...options,
      timeoutMs: 40,
      fetch: () =>
        Promise.resolve(new Response(new ReadableStream({ cancel }))),
    });
    await expect(guarded(endpoint)).rejects.toMatchObject({
      code: "REQUEST_TIMEOUT",
    });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("propagates a Request's caller signal and bounds a stalled DNS lookup", async () => {
    const dnsLookup = vi.fn(() => new Promise<string[]>(() => undefined));
    const fetch = vi.fn();
    const guarded = createExternalMcpFetch({ ...options, dnsLookup, fetch });
    const controller = new AbortController();
    const result = guarded(
      new Request(endpoint, { signal: controller.signal }),
    );
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    const timed = createExternalMcpFetch({
      ...options,
      timeoutMs: 40,
      dnsLookup,
      fetch,
    });
    await expect(timed(endpoint)).rejects.toMatchObject({
      code: "REQUEST_TIMEOUT",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects a real self-signed TLS certificate using the default trust store", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "openseo-mcp-egress-"));
    try {
      const key = join(tmp, "key.pem");
      const cert = join(tmp, "cert.pem");
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-days",
          "1",
          "-subj",
          "/CN=127.0.0.1",
          "-keyout",
          key,
          "-out",
          cert,
        ],
        { stdio: "ignore" },
      );
      const server = createServer({
        key: readFileSync(key),
        cert: readFileSync(cert),
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      try {
        const address = server.address();
        if (!address || typeof address === "string")
          throw new Error("Expected a TCP listener");
        const guarded = createExternalMcpFetch({
          ...options,
          // Bind the fake public hostname to the local TLS fixture for this
          // test while retaining the real Node fetch trust checks.
          fetch: (_input, init) =>
            globalThis.fetch(`https://127.0.0.1:${address.port}/tools`, init),
        });
        await expect(guarded(endpoint)).rejects.toMatchObject({
          code: "TLS_ERROR",
        });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
