import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError } from "@/server/lib/errors";
import {
  isCrawlableUrl,
  normalizeAndValidateStartUrl,
  validateExternalMcpEndpointUrl,
} from "@/server/lib/audit/url-policy";

describe("normalizeAndValidateStartUrl", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("adds https when protocol is missing and strips hash", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ Status: 0, Answer: [] }), {
        status: 200,
        headers: { "content-type": "application/dns-json" },
      }),
    );

    await expect(
      normalizeAndValidateStartUrl("example.com/path#section"),
    ).resolves.toBe("https://example.com/path");
  });

  it("blocks localhost-like targets", async () => {
    await expect(
      normalizeAndValidateStartUrl("http://localhost:3000"),
    ).rejects.toMatchObject({
      code: "CRAWL_TARGET_BLOCKED",
    } satisfies Partial<AppError>);
  });

  it("blocks private ip targets", async () => {
    await expect(
      normalizeAndValidateStartUrl("http://192.168.0.10"),
    ).rejects.toMatchObject({
      code: "CRAWL_TARGET_BLOCKED",
    } satisfies Partial<AppError>);
  });

  it("fails closed on a DoH redirect using Workers-compatible manual redirect handling", async () => {
    vi.mocked(fetch).mockImplementation(() =>
      Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: "https://resolver.example.test/dns-query" },
        }),
      ),
    );
    await expect(
      validateExternalMcpEndpointUrl("https://example.com/"),
    ).rejects.toMatchObject({ code: "CRAWL_TARGET_BLOCKED" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("https://cloudflare-dns.com/dns-query?"),
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("rejects invalid URL input", async () => {
    await expect(
      normalizeAndValidateStartUrl("not a url"),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    } satisfies Partial<AppError>);
  });
});

describe("outbound URL and DNS policy", () => {
  it.each([
    "file:///etc/passwd",
    "ftp://example.com",
    "javascript:alert(1)",
    "data:text/plain,hello",
    "gopher://example.com",
    "https://user:pass@example.com/",
    "https://@example.com/",
    "https://127.1/",
    "https://0x08080808/",
    "https://008.008.008.008/",
    "https://[2001:db8:::1]/",
    "https://[fe80::1%25eth0]/",
  ])("rejects malformed or ambiguous endpoint %s", async (input) => {
    await expect(normalizeAndValidateStartUrl(input)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect(isCrawlableUrl(input)).toBe(false);
  });

  it.each([
    "[64:ff9b::127.0.0.1]",
    "[0:0:0:0:0:0:0808:0808]",
    "[::]",
    "[::1]",
    "[fec0::1]",
    "[ff02::1]",
    "[fd00:ec2::254]",
    "[fe80::1]",
    "[::ffff:127.0.0.1]",
    "site.local",
    "site.localhost",
    "localhost.",
    "site.localdomain",
    "site.internal",
    "router.home.arpa",
    "metadata",
    "metadata.google.internal",
    "169.254.169.254",
    "100.100.100.200",
  ])("blocks non-public destinations %s", async (host) => {
    const url = `https://${host}/`;
    await expect(normalizeAndValidateStartUrl(url)).rejects.toMatchObject({
      code: "CRAWL_TARGET_BLOCKED",
    });
    expect(isCrawlableUrl(url)).toBe(false);
  });

  it.each([
    ["https://[64:ff9b::8.8.8.8]/", "https://[64:ff9b::808:808]/"],
    ["https://[::ffff:8.8.8.8]/", "https://[::ffff:808:808]/"],
    ["https://[2606:4700:0:0:0:0:0:1111]/", "https://[2606:4700::1111]/"],
  ])("normalizes the public IP literal %s", async (input, expected) => {
    await expect(validateExternalMcpEndpointUrl(input)).resolves.toBe(expected);
  });

  it.each([
    () => Promise.resolve([]),
    () => Promise.reject(new Error("DNS unavailable")),
  ])(
    "fails closed for missing DNS answers while the crawl default still works",
    async (dnsLookup) => {
      const url = "https://example.com/";
      await expect(
        normalizeAndValidateStartUrl(url, { dnsLookup }),
      ).resolves.toBe(url);
      await expect(
        validateExternalMcpEndpointUrl(url, { dnsLookup }),
      ).rejects.toMatchObject({
        code: "CRAWL_TARGET_BLOCKED",
      });
    },
  );

  it("checks both address families and accepts a public answer in one family", async () => {
    const dnsLookup = vi.fn((_host: string, family: string) =>
      Promise.resolve(family === "A" ? ["8.8.8.8"] : []),
    );
    await expect(
      validateExternalMcpEndpointUrl("HTTPS://example.com/a", { dnsLookup }),
    ).resolves.toBe("https://example.com/a");
    expect(dnsLookup.mock.calls).toEqual([
      ["example.com", "A"],
      ["example.com", "AAAA"],
    ]);
    await expect(
      validateExternalMcpEndpointUrl("http://example.com/", { dnsLookup }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it.each(["64:ff9b:0:0:0:0:7f00:1", "fe90::1%eth0", "not-an-address"])(
    "blocks an unsafe AAAA answer even if A returned a public address (%s)",
    async (address) => {
      const dnsLookup = (_host: string, family: string) =>
        Promise.resolve(family === "A" ? ["8.8.8.8"] : [address]);
      await expect(
        validateExternalMcpEndpointUrl("https://example.com/", { dnsLookup }),
      ).rejects.toMatchObject({ code: "CRAWL_TARGET_BLOCKED" });
    },
  );

  it("blocks public A records if the AAAA lookup fails", async () => {
    await expect(
      validateExternalMcpEndpointUrl("https://example.com/", {
        dnsLookup: (_host, family) =>
          family === "A"
            ? Promise.resolve(["8.8.8.8"])
            : Promise.reject(new Error("DNS unavailable")),
      }),
    ).rejects.toMatchObject({ code: "CRAWL_TARGET_BLOCKED" });
  });
});
