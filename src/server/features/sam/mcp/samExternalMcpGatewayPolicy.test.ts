import { describe, it, expect } from "vitest";
import * as policy from "../../../../../docker/sam-mcp-gateway/policy.mjs";

describe("gateway policy", () => {
  describe("isBlockedIpv4Octets", () => {
    const cases: [number[], boolean][] = [
      [[0, 0, 0, 1], true],
      [[10, 0, 0, 1], true],
      [[100, 64, 0, 1], true],
      [[127, 0, 0, 1], true],
      [[169, 254, 169, 254], true],
      [[172, 16, 0, 1], true],
      [[192, 0, 0, 1], true],
      [[192, 0, 2, 1], true],
      [[192, 168, 1, 1], true],
      [[198, 18, 0, 1], true],
      [[198, 19, 0, 1], true],
      [[198, 51, 100, 1], true],
      [[203, 0, 113, 1], true],
      [[224, 0, 0, 1], true],
      [[8, 8, 8, 8], false],
      [[93, 184, 216, 34], false],
      [[172, 15, 255, 255], false],
      [[172, 32, 0, 1], false],
      [[100, 63, 255, 255], false],
    ];
    for (const [octets, expected] of cases) {
      it(`${octets.join(".")} -> ${expected}`, () => {
        expect(policy.isBlockedIpv4Octets(octets)).toBe(expected);
      });
    }
  });

  describe("isBlockedAddress ipv6", () => {
    const blocked = [
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:169.254.169.254",
      "64:ff9b::93.184.216.34",
      "64:ff9b:1::1",
      "2002:c000:0201::",
      "2001:0000::1",
      "2001:db8::1",
      "fc00::1",
      "fd00:ec2::254",
      "fe80::1",
      "fec0::1",
      "ff02::1",
    ];
    for (const a of blocked) {
      it(`blocks ${a}`, () => {
        expect(policy.isBlockedAddress(a)).toBe(true);
      });
    }
    it("allows public ipv6", () => {
      expect(
        policy.isBlockedAddress("2606:2800:220:1:248:1893:25c8:1946"),
      ).toBe(false);
    });
  });

  describe("hostnames", () => {
    const blocked = [
      "localhost",
      "metadata",
      "metadata.google.internal",
      "open-seo-dev",
      "openseo-dev-app",
      "openseo-scheduler",
      "searxng",
      "sam-searxng",
      "sam-browser-bridge",
      "sam-mcp-gateway",
      "foo.localhost",
      "x.local",
      "singlelabel",
    ];
    for (const h of blocked) {
      it(`blocks ${h}`, () => {
        expect(policy.isBlockedHostname(h)).toBe(true);
      });
    }
    it("allows public multi-label", () => {
      expect(policy.isBlockedHostname("example.com")).toBe(false);
    });
  });

  describe("validateTargetUrl", () => {
    it("rejects http scheme by default", async () => {
      const r = await policy.validateTargetUrl("http://example.com", null, {});
      expect(r.ok).toBe(false);
    });
    it("rejects file/ftp", async () => {
      expect(
        (await policy.validateTargetUrl("file:///etc/passwd", null, {})).ok,
      ).toBe(false);
      expect(
        (await policy.validateTargetUrl("ftp://example.com", null, {})).ok,
      ).toBe(false);
    });
    it("rejects embedded credentials", async () => {
      expect(
        (await policy.validateTargetUrl("https://u:p@example.com", null, {}))
          .ok,
      ).toBe(false);
    });
    it("rejects % in authority", async () => {
      expect(
        (await policy.validateTargetUrl("https://ex%2eample.com", null, {})).ok,
      ).toBe(false);
    });
    it("rejects origin mismatch", async () => {
      const r = await policy.validateTargetUrl(
        "https://a.com/x",
        "https://b.com",
        {},
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe("origin_mismatch");
    });
    it("accepts https", async () => {
      const r = await policy.validateTargetUrl(
        "https://example.com/x",
        "https://example.com",
        {},
      );
      expect(r.ok).toBe(true);
    });
  });

  describe("resolveAndValidateTarget", () => {
    it("fails closed on DNS error", async () => {
      const r = await policy.resolveAndValidateTarget("https://example.com", {
        lookup: async () => {
          throw new Error("boom");
        },
      });
      expect(r.ok).toBe(false);
    });
    it("fails on empty DNS", async () => {
      const r = await policy.resolveAndValidateTarget("https://example.com", {
        lookup: async () => [],
      });
      expect(r.ok).toBe(false);
    });
    it("rejects mixed public+private", async () => {
      const r = await policy.resolveAndValidateTarget("https://example.com", {
        lookup: async () => [{ address: "8.8.8.8" }, { address: "10.0.0.1" }],
      });
      expect(r.ok).toBe(false);
    });
    it("pins address on success", async () => {
      const r = await policy.resolveAndValidateTarget("https://example.com", {
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      });
      expect(r.ok).toBe(true);
      expect("pinnedAddress" in r ? r.pinnedAddress : undefined).toBe(
        "93.184.216.34",
      );
    });
  });

  describe("validateCustomHeaderName", () => {
    it("accepts valid", () => {
      expect(policy.validateCustomHeaderName("x-api-key")).toBe(true);
    });
    it("rejects forbidden", () => {
      expect(policy.validateCustomHeaderName("authorization")).toBe(false);
      expect(policy.validateCustomHeaderName("host")).toBe(false);
      expect(policy.validateCustomHeaderName("x-forwarded-for")).toBe(false);
      expect(policy.validateCustomHeaderName("mcp-session-id")).toBe(false);
    });
    it("rejects bad shape", () => {
      expect(policy.validateCustomHeaderName("X API")).toBe(false);
    });
  });

  describe("filterForwardRequestHeaders", () => {
    it("allowlists only", () => {
      const out = policy.filterForwardRequestHeaders(
        {
          "content-type": "application/json",
          "x-evil": "1",
          accept: "text/event-stream",
        },
        null,
      );
      expect(out["content-type"]).toBe("application/json");
      expect(out.accept).toBe("text/event-stream");
      expect(out["x-evil"]).toBeUndefined();
    });
    it("rejects CR/LF values", () => {
      const out = policy.filterForwardRequestHeaders(
        { accept: "a\r\nb" },
        null,
      );
      expect(out.accept).toBeUndefined();
    });
    it("includes custom api key header", () => {
      const out = policy.filterForwardRequestHeaders(
        { "x-api-key": "secret" },
        "x-api-key",
      );
      expect(out["x-api-key"]).toBe("secret");
    });
  });

  describe("filterForwardResponseHeaders", () => {
    it("strips location and set-cookie", () => {
      const out = policy.filterForwardResponseHeaders({
        "content-type": "text/plain",
        location: "https://evil",
        "set-cookie": "a=b",
      });
      expect(out["content-type"]).toBe("text/plain");
      expect(out.location).toBeUndefined();
      expect(out["set-cookie"]).toBeUndefined();
    });
  });

  describe("redactForLog", () => {
    it("redacts secret fields", () => {
      const r = policy.redactForLog({
        authorization: "Bearer x",
        foo: "bar",
      }) as Record<string, unknown>;
      expect(r.authorization).toBe("[REDACTED]");
      expect(r.foo).toBe("bar");
    });
  });

  describe("logGatewayEvent", () => {
    it("emits safe fields only", () => {
      const lines: string[] = [];
      policy.logGatewayEvent(
        {
          event: "t",
          method: "POST",
          origin: "https://x",
          status: 200,
          code: "OK",
          durationMs: 5,
          bytes: 10,
          caller: "c",
          authorization: "secret",
          body: "payload",
        } as Record<string, unknown>,
        { log: (l: string) => lines.push(l) },
      );
      const obj = JSON.parse(lines[0]);
      expect(obj.authorization).toBeUndefined();
      expect(obj.body).toBeUndefined();
      expect(obj.status).toBe(200);
    });
  });
});
