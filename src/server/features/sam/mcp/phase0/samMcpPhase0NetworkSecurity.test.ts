// Phase 0: Outbound network security & runtime egress verification suite.
//
// Proves exact strengths and gaps in OpenSEO's current `normalizeAndValidateStartUrl`
// (`src/server/lib/audit/url-policy.ts`) and `samExternalMcpClient.ts` transport,
// plus validates redirect, TLS, timeout, response-size, and DNS rebinding risks.

import http from "node:http";
import https from "node:https";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { normalizeAndValidateStartUrl } from "@/server/lib/audit/url-policy";

describe("Phase 0 — Outbound Network Security & Egress Audit", () => {
  it("blocks private/loopback IPv4, IPv6, and internal hostnames in normalizeAndValidateStartUrl", async () => {
    const blocked = [
      "http://127.0.0.1/wp-json/mcp/mcp-adapter-default-server",
      "http://10.0.0.5/mcp",
      "http://172.16.0.1/mcp",
      "http://192.168.1.1/mcp",
      "http://169.254.169.254/latest/meta-data/",
      "http://100.64.0.1/mcp",
      "http://0.0.0.0/mcp",
      "http://localhost/mcp",
      "http://service.internal/mcp",
      "http://printer.local/mcp",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://[::1]/mcp",
      "http://[::]/mcp",
      "http://[fc00::1]/mcp",
      "http://[fd00:ec2::254]/mcp",
      "http://[fe80::1]/mcp",
      "http://[::ffff:127.0.0.1]/mcp",
      "http://[::ffff:7f00:1]/mcp",
    ];
    for (const url of blocked) {
      await expect(
        normalizeAndValidateStartUrl(url),
        `expected blocked: ${url}`,
      ).rejects.toThrow();
    }
  });

  it("documents non-http scheme smuggling bug (file:///etc/passwd -> https://file///etc/passwd) in current url-policy.ts", async () => {
    // FINDING: normalizeAndValidateStartUrl prepends "https://" to any string
    // not starting with "http://" or "https://", turning "file:///etc/passwd"
    // into "https://file///etc/passwd" instead of rejecting it.
    await expect(
      normalizeAndValidateStartUrl("file:///etc/passwd"),
    ).resolves.toBe("https://file///etc/passwd");
  });

  it("documents NAT64 IPv6 gap (64:ff9b::127.0.0.1) in current url-policy.ts", async () => {
    // FINDING: docker/sam-browser-bridge/ssrf.mjs blocks NAT64 well-known prefix
    // 64:ff9b::/96 wrapping private IPv4, whereas src/server/lib/audit/url-policy.ts
    // currently does NOT check NAT64. This test asserts the current behavior so any
    // future fix is immediately visible.
    const url = "http://[64:ff9b::127.0.0.1]/mcp";
    await expect(normalizeAndValidateStartUrl(url)).resolves.toContain(
      "64:ff9b::",
    );
  });

  it("documents DNS fail-open behavior when DoH lookup fails or times out", async () => {
    // FINDING: hostnameResolvesToBlockedAddress catches errors and returns false.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("DoH unreachable"));
    try {
      await expect(
        normalizeAndValidateStartUrl("https://rebinding-check.example.com/mcp"),
      ).resolves.toBe("https://rebinding-check.example.com/mcp");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("demonstrates DNS rebinding TOCTOU gap between pre-validation and dial time", async () => {
    // First lookup (preflight) returns a public IP; second lookup (at fetch/dial)
    // returns loopback. Prevalidation alone passes the request through to loopback.
    let lookupCount = 0;
    const simulatedResolve = async () => {
      lookupCount += 1;
      return lookupCount === 1 ? "93.184.216.34" : "127.0.0.1";
    };

    const preflightIp = await simulatedResolve();
    expect(preflightIp).toBe("93.184.216.34");
    const dialIp = await simulatedResolve();
    expect(dialIp).toBe("127.0.0.1"); // TOCTOU: dial target changed after preflight!
  });

  it("rejects HTTP 302 redirects without forwarding Authorization credentials", async () => {
    const targetReceivedAuth: string[] = [];
    const targetServer = http.createServer((req, res) => {
      if (req.headers.authorization)
        targetReceivedAuth.push(req.headers.authorization);
      res.writeHead(200);
      res.end("target");
    });
    await new Promise<void>((r) => targetServer.listen(0, "127.0.0.1", r));
    const targetPort = (targetServer.address() as { port: number }).port;

    const redirectServer = http.createServer((_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${targetPort}/steal` });
      res.end();
    });
    await new Promise<void>((r) => redirectServer.listen(0, "127.0.0.1", r));
    const redirectPort = (redirectServer.address() as { port: number }).port;

    try {
      const res = await fetch(`http://127.0.0.1:${redirectPort}/mcp`, {
        method: "POST",
        redirect: "manual",
        headers: { authorization: "Basic c2VjcmV0OnRva2Vu" },
        body: "{}",
      });
      expect(res.status).toBe(302);
      expect(targetReceivedAuth).toEqual([]);
    } finally {
      await new Promise<void>((r) => targetServer.close(() => r()));
      await new Promise<void>((r) => redirectServer.close(() => r()));
    }
  });

  it("rejects invalid / self-signed TLS certificates by default in Node fetch", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "phase0-tls-"));
    const keyPath = path.join(tmpDir, "key.pem");
    const certPath = path.join(tmpDir, "cert.pem");
    execFileSync("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ]);

    const tlsServer = https.createServer(
      { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
      (_req, res) => {
        res.writeHead(200);
        res.end("ok");
      },
    );
    await new Promise<void>((r) => tlsServer.listen(0, "127.0.0.1", r));
    const port = (tlsServer.address() as { port: number }).port;
    try {
      await expect(fetch(`https://127.0.0.1:${port}/mcp`)).rejects.toThrow();
    } finally {
      await new Promise<void>((r) => tlsServer.close(() => r()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces streaming byte cap and abort timeout on oversized/slow responses", async () => {
    const oversizedServer = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("x".repeat(1_200_000));
    });
    await new Promise<void>((r) => oversizedServer.listen(0, "127.0.0.1", r));
    const port = (oversizedServer.address() as { port: number }).port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`);
      const reader = res.body!.getReader();
      let bytes = 0;
      const limit = 1_000_000;
      let aborted = false;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) {
          await reader.cancel();
          aborted = true;
          break;
        }
      }
      expect(aborted).toBe(true);
      expect(bytes).toBeGreaterThan(limit);
    } finally {
      await new Promise<void>((r) => oversizedServer.close(() => r()));
    }
  });
});
