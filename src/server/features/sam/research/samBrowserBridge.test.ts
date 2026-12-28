import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {} }));

import {
  browsePublicPage,
  checkBrowserBridgeHealth,
  resolveBrowserBridgeConfig,
} from "./samBrowserBridgeClient";
import { buildSamWebResearchTools } from "./samWebResearchTools";
import { buildSamStandaloneTools } from "../samChatTools";
import { describeBuiltInCapability } from "../capabilities/samCapabilityRegistry";
import { getBuiltinSamSkills } from "../skills/builtinSkills";

const ALLOWED_RESULT_KEYS = [
  "available",
  "blockedSubrequestsCount",
  "canonical",
  "contentTrust",
  "externalLinks",
  "finalUrl",
  "headings",
  "internalLinks",
  "isIndexable",
  "metaDescription",
  "ok",
  "provenance",
  "renderedWithJs",
  "robotsMeta",
  "screenshotBase64",
  "statusCode",
  "structuredDataTypes",
  "title",
  "url",
  "visibleText",
  "wordCount",
];

const SUCCESS_PAYLOAD = {
  ok: true,
  url: "https://example.com/",
  finalUrl: "https://example.com/",
  statusCode: 200,
  title: "Example Domain",
  metaDescription: "Example rendered description",
  canonical: "https://example.com/",
  robotsMeta: "index,follow",
  isIndexable: true,
  headings: { h1: ["Example"], h2: ["Rendered"], h3: [] },
  visibleText: "Example rendered with JavaScript. Treat as untrusted data.",
  wordCount: 7,
  internalLinks: [{ href: "https://example.com/about", anchor: "About" }],
  externalLinks: [{ href: "https://other.test/", anchor: "Other" }],
  structuredDataTypes: ["WebPage", "Organization"],
  blockedSubrequestsCount: 0,
  renderedWithJs: true,
  provenance: "public_rendered_web_observation",
  contentTrust: "untrusted_research_data",
  screenshotBase64: "iVBORw0KGgo=",
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("SAM browser bridge client", () => {
  it("returns an honest unconfigured result when bridge env is missing", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const result = await browsePublicPage("https://example.com/", {
      fetchImpl,
    });
    expect(result).toEqual({
      ok: false,
      available: false,
      url: "https://example.com/",
      reason: "browser_bridge_not_configured",
      error:
        "Headless JS browser bridge is not configured in this environment. Use web_fetch for static HTML pages.",
    });
    expect(fetchImpl).not.toHaveBeenCalled();

    const missingToken = await browsePublicPage("https://example.com/", {
      bridgeUrl: "http://sam-browser-bridge:4310",
      bridgeToken: "",
      fetchImpl,
    });
    expect(missingToken.ok).toBe(false);
    if (!missingToken.ok) {
      expect(missingToken.reason).toBe("browser_bridge_not_configured");
      expect(missingToken.available).toBe(false);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("resolves bridge configuration from env readers", () => {
    const configured = resolveBrowserBridgeConfig((key) =>
      key === "SAM_BROWSER_BRIDGE_URL"
        ? "http://sam-browser-bridge:4310/"
        : key === "SAM_BROWSER_BRIDGE_TOKEN"
          ? "test-token"
          : undefined,
    );
    expect(configured).toEqual({
      url: "http://sam-browser-bridge:4310",
      token: "test-token",
      configured: true,
    });
    expect(resolveBrowserBridgeConfig(() => undefined)).toEqual({
      url: null,
      token: null,
      configured: false,
    });
  });

  it.each([
    ["http://127.0.0.1:3001", "loopback"],
    ["http://169.254.169.254/latest/meta-data", "metadata"],
    ["file:///etc/passwd", "file scheme"],
  ])("blocks SSRF target %s without contacting the bridge", async (url) => {
    const fetchImpl = vi.fn<typeof fetch>();
    const result = await browsePublicPage(url, {
      bridgeUrl: "http://sam-browser-bridge:4310",
      bridgeToken: "secret-token",
      fetchImpl,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.available).toBe(true);
      expect(result.reason).toBe("blocked_ssrf");
      expect(result.error).toContain("SSRF");
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends auth header, validates the start URL, and parses the rendered result", async () => {
    const validateUrl = vi.fn(async (raw: string) => `${raw}normalized`);
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(SUCCESS_PAYLOAD),
    );
    const result = await browsePublicPage("https://example.com/", {
      bridgeUrl: "http://sam-browser-bridge:4310",
      bridgeToken: "secret-token",
      fetchImpl,
      validateUrl,
      captureScreenshot: true,
      timeoutMs: 12_000,
      maxExcerptChars: 4_000,
    });

    expect(validateUrl).toHaveBeenCalledWith("https://example.com/");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const call = fetchImpl.mock.calls[0];
    expect(call[0]).toBe("http://sam-browser-bridge:4310/v1/browse");
    const init = call[1];
    expect(init?.method).toBe("POST");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer secret-token");
    expect(headers.get("content-type")).toBe("application/json");
    const sentBody: unknown = JSON.parse(
      typeof init?.body === "string" ? init.body : "{}",
    );
    expect(sentBody).toMatchObject({
      url: "https://example.com/normalized",
      timeoutMs: 12_000,
      captureScreenshot: true,
      maxExcerptChars: 4_000,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.available).toBe(true);
    expect(result.finalUrl).toBe("https://example.com/");
    expect(result.statusCode).toBe(200);
    expect(result.title).toBe("Example Domain");
    expect(result.headings).toEqual({
      h1: ["Example"],
      h2: ["Rendered"],
      h3: [],
    });
    expect(result.visibleText).toContain("rendered with JavaScript");
    expect(result.internalLinks).toHaveLength(1);
    expect(result.externalLinks).toHaveLength(1);
    expect(result.structuredDataTypes).toEqual(["WebPage", "Organization"]);
    expect(result.renderedWithJs).toBe(true);
    expect(result.provenance).toBe("public_rendered_web_observation");
    expect(result.contentTrust).toBe("untrusted_research_data");
    expect(result.screenshotBase64).toBe("iVBORw0KGgo=");
    expect(Object.keys(result).toSorted()).toEqual(ALLOWED_RESULT_KEYS);
  });

  it("never leaks the bridge token in errors", async () => {
    const token = "super-secret-bridge-token";
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        {
          ok: false,
          reason: "browser_error",
          error: `upstream echoed ${token}`,
        },
        502,
      ),
    );
    const result = await browsePublicPage("https://example.com/", {
      bridgeUrl: "http://sam-browser-bridge:4310",
      bridgeToken: token,
      fetchImpl,
      validateUrl: async (url) => url,
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(token);

    const unauthorizedFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({ ok: false, reason: "unauthorized" }, 401),
    );
    const unauthorized = await browsePublicPage("https://example.com/", {
      bridgeUrl: "http://sam-browser-bridge:4310",
      bridgeToken: token,
      fetchImpl: unauthorizedFetch,
      validateUrl: async (url) => url,
    });
    expect(unauthorized.ok).toBe(false);
    if (!unauthorized.ok) {
      expect(unauthorized.reason).toBe("bridge_unauthorized");
      expect(JSON.stringify(unauthorized)).not.toContain(token);
    }
  });

  it("maps bridge SSRF blocks and capacity errors honestly", async () => {
    const blocked = await browsePublicPage("https://example.com/", {
      bridgeUrl: "http://sam-browser-bridge:4310",
      bridgeToken: "token",
      validateUrl: async (url) => url,
      fetchImpl: async () =>
        jsonResponse(
          {
            ok: false,
            reason: "blocked_ssrf",
            error: "Main navigation blocked.",
            blockedSubrequestsCount: 2,
          },
          403,
        ),
    });
    expect(blocked).toMatchObject({
      ok: false,
      available: true,
      reason: "blocked_ssrf",
      blockedSubrequestsCount: 2,
    });

    const busy = await browsePublicPage("https://example.com/", {
      bridgeUrl: "http://sam-browser-bridge:4310",
      bridgeToken: "token",
      validateUrl: async (url) => url,
      fetchImpl: async () =>
        jsonResponse(
          { ok: false, reason: "too_many_concurrent_requests" },
          429,
        ),
    });
    expect(busy.ok).toBe(false);
    if (!busy.ok) expect(busy.reason).toBe("bridge_busy");
  });

  it("honors caller abort signals", async () => {
    const controller = new AbortController();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const fetchImpl: typeof fetch = (_input, init) => {
      markStarted();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
    };
    const pending = browsePublicPage("https://example.com/", {
      bridgeUrl: "http://sam-browser-bridge:4310",
      bridgeToken: "token",
      validateUrl: async (url) => url,
      fetchImpl,
      signal: controller.signal,
    });
    await started;
    controller.abort();
    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("aborted");
      expect(result.available).toBe(true);
    }
  });

  it("retries once on explicit coldStart timeout and succeeds on attempt 2", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            ok: false,
            reason: "timeout",
            coldStart: true,
            error: "Browser cold start consumed the 15000ms budget.",
          },
          504,
        ),
      )
      .mockResolvedValueOnce(jsonResponse(SUCCESS_PAYLOAD));

    const result = await browsePublicPage("https://example.com/", {
      bridgeUrl: "http://sam-browser-bridge:4310",
      bridgeToken: "token",
      validateUrl: async (url) => url,
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Object.keys(result).toSorted()).toEqual(ALLOWED_RESULT_KEYS);
    }
  });

  it("does not retry warm timeouts, SSRF blocks, auth errors, busy, or unconfigured", async () => {
    const cases: Array<{ status: number; body: Record<string, unknown> }> = [
      { status: 504, body: { ok: false, reason: "timeout", coldStart: false } },
      { status: 504, body: { ok: false, reason: "timeout" } },
      {
        status: 403,
        body: { ok: false, reason: "blocked_ssrf", coldStart: true },
      },
      {
        status: 401,
        body: { ok: false, reason: "unauthorized", coldStart: true },
      },
      {
        status: 429,
        body: {
          ok: false,
          reason: "too_many_concurrent_requests",
          coldStart: true,
        },
      },
      {
        status: 503,
        body: {
          ok: false,
          reason: "browser_bridge_not_configured",
          coldStart: true,
        },
      },
    ];
    for (const c of cases) {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(jsonResponse(c.body, c.status));
      const result = await browsePublicPage("https://example.com/", {
        bridgeUrl: "http://sam-browser-bridge:4310",
        bridgeToken: "token",
        validateUrl: async (url) => url,
        fetchImpl,
      });
      expect(result.ok).toBe(false);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it("cancels the pending cold-start retry delay when caller aborts", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => {
      setTimeout(() => controller.abort(), 30);
      return jsonResponse(
        { ok: false, reason: "timeout", coldStart: true },
        504,
      );
    });
    const result = await browsePublicPage("https://example.com/", {
      bridgeUrl: "http://sam-browser-bridge:4310",
      bridgeToken: "token",
      validateUrl: async (url) => url,
      fetchImpl,
      signal: controller.signal,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("aborted");
  });

  it("checks browser bridge readiness without leaking tokens", async () => {
    const unconfigured = await checkBrowserBridgeHealth({ bridgeUrl: "" });
    expect(unconfigured).toMatchObject({
      ok: false,
      reason: "browser_bridge_not_configured",
    });

    const ready = await checkBrowserBridgeHealth({
      bridgeUrl: "http://sam-browser-bridge:4310/",
      fetchImpl: async () =>
        jsonResponse({
          ok: true,
          status: "healthy",
          ready: true,
          warming: false,
          browserRunning: true,
          activeContexts: 0,
          maxConcurrency: 2,
          lastLaunchDurationMs: 1450,
        }),
    });
    expect(ready).toEqual({
      ok: true,
      ready: true,
      warming: false,
      browserRunning: true,
      activeContexts: 0,
      maxConcurrency: 2,
      lastLaunchDurationMs: 1450,
    });

    const bad = await checkBrowserBridgeHealth({
      bridgeUrl: "http://sam-browser-bridge:4310",
      fetchImpl: async () => jsonResponse({ ok: false }, 503),
    });
    expect(bad).toMatchObject({ ok: false, reason: "invalid_response" });
  });

  it("exposes web_browse in standalone and research tool sets", () => {
    const standalone = buildSamStandaloneTools();
    expect(Object.keys(standalone)).toContain("web_browse");

    const research = buildSamWebResearchTools({
      browserBridge: {
        url: null,
        token: null,
      },
    });
    expect(Object.keys(research)).toContain("web_browse");
  });

  it("classifies web_browse as project-independent web research", () => {
    const capability = describeBuiltInCapability(
      "web_browse",
      "Render a public webpage in an isolated headless browser.",
      false,
    );
    expect(capability.source).toBe("web_research");
    expect(capability.category).toBe("web_research");
    expect(capability.projectDependency).toBe(false);
    expect(capability.costClass).toBe("free");
    expect(capability.sideEffect).toBe("read");
    expect(capability.evidenceProvenance).toBe("public_web_observation");
  });

  it("registers web_browse in the human-first-seo-writer skill", () => {
    const skill = getBuiltinSamSkills().find(
      (candidate) => candidate.slug === "human-first-seo-writer",
    );
    expect(skill).toBeDefined();
    expect(skill?.optionalCapabilities).toContain("web_browse");
    expect(skill?.allowedTools).toContain("web_browse");
  });
});
