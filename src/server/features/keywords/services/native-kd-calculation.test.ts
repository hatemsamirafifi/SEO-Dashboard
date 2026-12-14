import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/lib/r2-cache", () => ({
  hasR2Binding: vi.fn(() => false),
  getCached: vi.fn(async () => null),
  setCached: vi.fn(async () => {}),
  deleteCached: vi.fn(async () => {}),
}));
vi.mock("@/server/lib/seo-data/providers/ssrf-guard", () => ({
  isCrawlTargetBlocked: vi.fn(async () => false),
}));
vi.mock("@/server/lib/serper/credits", async (importOriginal) => {
  const actual = await importOriginal<typeof serperCreditsTypes>();
  return {
    ...actual,
    enforceSerperRateSpacing: vi.fn(async () => {}),
  };
});

import type * as serperCreditsTypes from "@/server/lib/serper/credits";
import * as serperSchema from "@/db/serper.schema";
import { resetNativeKdMemoryStoreForTests } from "@/server/features/keywords/repositories/NativeKdEvidenceRepository";
import * as oprService from "@/server/features/openpagerank/OpenPageRankService";
import * as kdSettingsService from "@/server/features/settings/services/KeywordDifficultySettingsService";
import * as serpProviderSettingsService from "@/server/features/settings/services/SerpProviderSettingsService";
import { setSerperQuotaDbForTests } from "@/server/lib/serper/quotaRepository";
import {
  buildSerperAccountHash,
  getSerperAccountAndOrgSpendAsync,
  resetSerperCreditStateForTests,
} from "@/server/lib/serper/credits";
import { normalizeUrlEvidenceKey } from "@/server/lib/keyword-difficulty/url-normalizer";
import { analyzePublicPageStructureSafely } from "@/server/lib/keyword-difficulty/stage-a-page-structure";
import {
  calculateNativeKdBatch,
  estimateNativeKdQuota,
} from "./native-kd-calculation";

function createDisposableSerperDb() {
  const sqlite = new DatabaseSync(":memory:");
  const migrationSql = fs.readFileSync(
    path.resolve(process.cwd(), "drizzle/0083_serper_hardening.sql"),
    "utf8",
  );
  for (const stmt of migrationSql.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) sqlite.exec(trimmed);
  }
  const db = drizzle(
    async (sqlStr, params, method) => {
      const prepared = sqlite.prepare(sqlStr);
      const args = params as Array<string | number | null>;
      if (method === "run") {
        prepared.run(...args);
        return { rows: [] };
      }
      if (method === "get") {
        const row = prepared.get(...args) as
          | Record<string, unknown>
          | undefined;
        return { rows: row ? Object.values(row) : [] };
      }
      const rows = prepared.all(...args) as Array<Record<string, unknown>>;
      return { rows: rows.map((r) => Object.values(r)) };
    },
    { schema: serperSchema },
  );
  return { sqlite, db };
}

function buildMockCrawlFetch() {
  return vi.fn<typeof fetch>(async (url) => {
    const target =
      typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (target.endsWith("/robots.txt")) {
      return new Response("User-agent: *\nAllow: /\n", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    }
    return new Response(
      `<!doctype html><html><head><title>Synthetic Turf Contractors Comparison</title><link rel="canonical" href="${target}"><script type="application/ld+json">{"@type":"WebPage"}</script></head><body><h1>Synthetic Turf Contractors Guide</h1><h2>Cost Factors</h2><p>${" turf installation details ".repeat(80)}</p><a href="/about">About</a><a href="https://external-ref.example/guide">Ref</a></body></html>`,
      {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      },
    );
  });
}

function buildMockSerperFetch(
  results: Array<{ position: number; link: string; title: string }>,
) {
  return vi.fn<typeof fetch>(async () => {
    return new Response(
      JSON.stringify({
        organic: results,
        credits: 1,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
}

function buildRawSerperFetch(payload: unknown, status = 200) {
  return vi.fn<typeof fetch>(async () => {
    const body =
      typeof payload === "string" ? payload : JSON.stringify(payload);
    return new Response(body, {
      status,
      headers: { "content-type": "application/json" },
    });
  });
}

function organicSix() {
  return [
    { position: 1, link: "https://one.example/a", title: "One" },
    { position: 2, link: "https://two.example/b", title: "Two" },
    { position: 3, link: "https://three.example/c", title: "Three" },
    { position: 4, link: "https://four.example/d", title: "Four" },
    { position: 5, link: "https://five.example/e", title: "Five" },
    { position: 6, link: "https://six.example/f", title: "Six" },
  ];
}

describe("Native KD On-Demand Calculation Pipeline", () => {
  let sqlite: DatabaseSync;
  const orgId = "org-calc-test";
  const projectId = "proj-calc-test";
  const fakeSerperKey = "serper-test-key-0001";

  beforeEach(() => {
    resetNativeKdMemoryStoreForTests();
    resetSerperCreditStateForTests();
    const created = createDisposableSerperDb();
    sqlite = created.sqlite;
    setSerperQuotaDbForTests(created.db as never);

    vi.spyOn(
      kdSettingsService,
      "getKeywordDifficultySettingsView",
    ).mockResolvedValue({
      source: "project",
      contract: {} as never,
      engineCStatus: "inactive_blocked",
      activationAllowed: false,
      writtenConfirmationReceived: false,
      billingExposureSummary: {
        protectiveBlockActive: true,
        confirmedPilotSpend: 0,
        uncertainDispatchHold: 0,
        combinedConservativeExposure: 0,
        note: "Test stub",
      },
      licensingState: {
        writtenConfirmationReceived: false,
        summary: "Test stub",
        blockedGates: [],
      },
      validationPlan: {} as never,
      noteActiveProviderBudgetsUntouched: true,
      nativeKd: {
        ...kdSettingsService.createDefaultNativeKdConfig(),
        mode: "experimental_serp_only",
        manualCalculationEnabled: true,
        retentionPolicyId: "bounded_local_7d",
        evidenceFreshnessHours: 168,
      },
    });

    vi.spyOn(
      serpProviderSettingsService,
      "resolveEffectiveSerpProviderConfig",
    ).mockResolvedValue({
      provider: "serper",
      source: "project",
      enabled: true,
      configured: true,
      apiKey: fakeSerperKey,
      creditSettings: {
        dailyLimit: 50,
        monthlyLimit: 500,
        maxRequestsPerAction: 20,
      },
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setSerperQuotaDbForTests(null);
    sqlite.close();
  });

  it("produces 0-cost preflight estimate and blocks live dispatch without confirmQuotaSpend", async () => {
    const estimate = await estimateNativeKdQuota({
      organizationId: orgId,
      projectId,
      locationCode: 2818,
      languageCode: "en",
      items: [
        { keyword: "synthetic turf contractors" },
        { keyword: "Synthetic Turf Contractors" },
        { keyword: "padel court builders" },
      ],
      forceRefresh: false,
      confirmQuotaSpend: false,
    });

    expect(estimate.uniqueKeywordCount).toBe(2);
    expect(estimate.reusableRetainedCount).toBe(0);
    expect(estimate.liveSerperSearchesRequired).toBe(2);
    expect(estimate.estimatedMaxOprDomains).toBe(0);
    expect(estimate.oprDerivedScoringAllowed).toBe(false);
    expect(estimate.requiresConfirmation).toBe(true);
    expect(estimate.blockedReason).toBeNull();
    expect(estimate.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });

    const serperFetch = buildMockSerperFetch([]);
    await expect(
      calculateNativeKdBatch(
        {
          organizationId: orgId,
          projectId,
          locationCode: 2818,
          languageCode: "en",
          items: [{ keyword: "synthetic turf contractors" }],
          confirmQuotaSpend: false,
        },
        { serperFetchFn: serperFetch },
      ),
    ).rejects.toThrow(/Explicit operator confirmation required/);
    expect(serperFetch).not.toHaveBeenCalled();
  });

  it("executes single & batch calculations, commits Serper credits, enforces OPR gate, and reuses retained cache", async () => {
    const oprSpy = vi.spyOn(oprService, "enrichWithOpenPageRank");
    const serperFetch = buildMockSerperFetch([
      {
        position: 1,
        link: "https://alpha-turf.example/services/install",
        title: "Synthetic Turf Contractors Egypt",
      },
      {
        position: 2,
        link: "https://beta-sports.example/turf-guide",
        title: "Turf Installation Guide",
      },
      {
        position: 3,
        link: "https://gamma-grass.example/prices",
        title: "Sports Turf Contractors",
      },
      {
        position: 4,
        link: "https://delta-build.example/courts",
        title: "Football Turf Company",
      },
      {
        position: 5,
        link: "https://epsilon-pitch.example/install",
        title: "Artificial Grass Contractors",
      },
      {
        position: 6,
        link: "https://zeta-turf.example/commercial",
        title: "Commercial Turf Surfaces",
      },
    ]);
    const crawlFetch = buildMockCrawlFetch();

    const batchRes = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [
          {
            keyword: "synthetic turf contractors",
            declaredIntent: "commercial",
          },
          { keyword: "padel court builders" },
        ],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: serperFetch, crawlFetchFn: crawlFetch },
    );

    expect(oprSpy).not.toHaveBeenCalled();
    expect(serperFetch).toHaveBeenCalledTimes(2);
    expect(batchRes.outcomes).toHaveLength(2);
    expect(batchRes.outcomes[0]?.status).toBe("calculated_live");
    expect(batchRes.outcomes[0]?.persisted).toBe(true);
    expect(batchRes.outcomes[0]?.record?.isValidatedKd).toBe(false);
    expect(batchRes.outcomes[0]?.record?.externalAiTransmissionEligible).toBe(
      false,
    );
    expect(batchRes.outcomes[0]?.record?.pageStructureParsedCount).toBe(6);
    expect(batchRes.outcomes[0]?.record?.rawHtmlArchived).toBe(false);
    expect(batchRes.crawlerRequestsUsed).toBeGreaterThan(0);

    const spend = await getSerperAccountAndOrgSpendAsync({
      organizationId: orgId,
      accountHash: buildSerperAccountHash(fakeSerperKey),
    });
    expect(spend.account.dailySpent).toBe(2);

    // Re-running without forceRefresh reuses retained evidence with 0 additional Serper calls
    const reuseRes = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "synthetic turf contractors" }],
        forceRefresh: false,
        confirmQuotaSpend: false,
      },
      { serperFetchFn: serperFetch, crawlFetchFn: crawlFetch },
    );
    expect(reuseRes.estimate.liveSerperSearchesRequired).toBe(0);
    expect(reuseRes.outcomes[0]?.status).toBe("reused_retained");
    expect(serperFetch).toHaveBeenCalledTimes(2);
  });

  it("handles Serper non-charge errors cleanly, supports partial completion, and tracks uncertain abort reservations", async () => {
    let callIdx = 0;
    const mixedSerperFetch = vi.fn<typeof fetch>(async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(JSON.stringify({ message: "Invalid API key" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          organic: [
            {
              position: 1,
              link: "https://one.example/a",
              title: "Padel Court",
            },
            { position: 2, link: "https://two.example/b", title: "Padel Club" },
            {
              position: 3,
              link: "https://three.example/c",
              title: "Padel Builders",
            },
            {
              position: 4,
              link: "https://four.example/d",
              title: "Padel Quote",
            },
            {
              position: 5,
              link: "https://five.example/e",
              title: "Padel Flooring",
            },
            {
              position: 6,
              link: "https://six.example/f",
              title: "Padel Specs",
            },
          ],
          credits: 1,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const crawlFetch = buildMockCrawlFetch();

    const partial = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [
          { keyword: "first failing kw" },
          { keyword: "second succeeding kw" },
        ],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: mixedSerperFetch, crawlFetchFn: crawlFetch },
    );

    expect(partial.outcomes[0]?.status).toBe("failed");
    expect(partial.outcomes[0]?.persisted).toBe(false);
    expect(partial.outcomes[1]?.status).toBe("calculated_live");

    const spendAfterMixed = await getSerperAccountAndOrgSpendAsync({
      organizationId: orgId,
      accountHash: buildSerperAccountHash(fakeSerperKey),
    });
    // HTTP 401 with invalid key non-charge evidence released reservation 1; only call 2 committed
    expect(spendAfterMixed.account.dailySpent).toBe(1);

    // AbortSignal cancellation marks in-flight or skips pending items without crash
    const controller = new AbortController();
    controller.abort();
    const aborted = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "cancelled kw" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: mixedSerperFetch, signal: controller.signal },
    );
    expect(aborted.outcomes[0]?.status).toBe("cancelled");
  });

  it("deduplicates concurrent in-flight calculations for the exact same scope", async () => {
    const serperFetch = buildMockSerperFetch([
      { position: 1, link: "https://one.example/a", title: "Concurrent Turf" },
      { position: 2, link: "https://two.example/b", title: "Concurrent Grass" },
      {
        position: 3,
        link: "https://three.example/c",
        title: "Concurrent Field",
      },
      {
        position: 4,
        link: "https://four.example/d",
        title: "Concurrent Pitch",
      },
      { position: 5, link: "https://five.example/e", title: "Concurrent Lawn" },
      { position: 6, link: "https://six.example/f", title: "Concurrent Arena" },
    ]);
    const crawlFetch = buildMockCrawlFetch();

    const payload = {
      organizationId: orgId,
      projectId,
      locationCode: 2818 as const,
      languageCode: "en" as const,
      items: [{ keyword: "concurrent deduplication turf" }],
      confirmQuotaSpend: true,
    };

    const [resA, resB] = await Promise.all([
      calculateNativeKdBatch(payload, {
        serperFetchFn: serperFetch,
        crawlFetchFn: crawlFetch,
      }),
      calculateNativeKdBatch(payload, {
        serperFetchFn: serperFetch,
        crawlFetchFn: crawlFetch,
      }),
    ]);

    expect(serperFetch).toHaveBeenCalledTimes(1);
    expect(resA.outcomes[0]?.status).toBe("calculated_live");
    expect(resB.outcomes[0]?.status).toBe("calculated_live");
  });

  it("strips BiDi and zero-width characters before parsing while preserving trimmed raw provenance", () => {
    const withMarks = normalizeUrlEvidenceKey("‏https://Example.com/page‎");
    expect(withMarks.valid).toBe(true);
    expect(withMarks.canonicalUrl).toBe("https://example.com/page");
    expect(withMarks.exactReturnedUrl).toBe(withMarks.rawUrl);
    expect(withMarks.rawUrl).toBe("‏https://Example.com/page‎");

    const withBom = normalizeUrlEvidenceKey("\uFEFFhttps://example.com\uFEFF");
    expect(withBom.valid).toBe(true);
    expect(withBom.canonicalUrl).toBe("https://example.com/");

    const zeroWidthInPath = normalizeUrlEvidenceKey(
      "https://example.com/a\u200Bb",
    );
    expect(zeroWidthInPath.valid).toBe(true);
    expect(zeroWidthInPath.canonicalUrl).toBe("https://example.com/ab");

    const onlyMarks = normalizeUrlEvidenceKey("‏‎");
    expect(onlyMarks.valid).toBe(false);
    expect(onlyMarks.canonicalUrl).toBeNull();
    expect(onlyMarks.urlKind).toBe("missing_or_invalid");

    expect(normalizeUrlEvidenceKey("javascript:alert(1)").valid).toBe(false);
    expect(
      normalizeUrlEvidenceKey("https://site.com/guide/").canonicalUrl,
    ).not.toBe(normalizeUrlEvidenceKey("https://site.com/guide").canonicalUrl);
  });

  it("keeps Arabic paths and IDN hosts deterministic through canonicalization", () => {
    const arabicPath = normalizeUrlEvidenceKey(
      "https://example.com/ملاعب-صناعية",
    );
    expect(arabicPath.valid).toBe(true);
    expect(arabicPath.canonicalUrl).toBe(
      "https://example.com/%D9%85%D9%84%D8%A7%D8%B9%D8%A8-%D8%B5%D9%86%D8%A7%D8%B9%D9%8A%D8%A9",
    );

    const idn = normalizeUrlEvidenceKey("https://مثال.مصر/");
    expect(idn.valid).toBe(true);
    expect(idn.hostname).toBe("xn--mgbh0fb.xn--wgbh1c");
    expect(idn.canonicalUrl).toBe("https://xn--mgbh0fb.xn--wgbh1c/");
    expect(idn.rootDomain).toBe(idn.hostname);
  });

  it("decodes HTML entities inside analyzePublicPageStructureSafely without archiving raw HTML", async () => {
    const crawlFetch = vi.fn<typeof fetch>(async (url) => {
      const target =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (target.endsWith("/robots.txt")) {
        return new Response("User-agent: *\nAllow: /\n", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }
      const html =
        "<html><head><title>أفضل &quot;ملاعب&quot; &#38; أسعار &#x627;&#x644;&#x644;&#x627;&#x639;&#x628;</title></head>" +
        "<body><h1>تجهيز &lt;ملاعب&gt; &#39;صناعية&#39; &apos;جديدة&apos;&nbsp;اليوم</h1><h2>المقاسات</h2>" +
        `<p>${" محتوى ".repeat(30)}</p></body></html>`;
      return new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });
    const res = await analyzePublicPageStructureSafely({
      url: "https://valid.example/entity-page",
      keyword: "تجهيز ملاعب صناعية",
      fetchFn: crawlFetch,
      minHostSpacingMs: 0,
    });
    expect(res.status).toBe("ok");
    expect(res.rawHtmlArchived).toBe(false);
    expect(res.features.title).toContain('"ملاعب"');
    expect(res.features.title).toContain("& أسعار");
    expect(res.features.title).toContain("اللاعب");
    expect(res.features.title).not.toContain("&quot;");
    expect(res.features.title).not.toContain("&#");
    expect(res.features.h1Text).toContain("<ملاعب>");
    expect(res.features.h1Text).toContain("'صناعية'");
    expect(res.features.h1Text).toContain("'جديدة' اليوم");
    expect(res.features.h1Text).not.toContain("&lt;");
    expect(res.features.h1Text).not.toContain("&nbsp;");
    expect(res.features.wordCount).toBeGreaterThan(0);
  });

  it("follows bounded redirects in analyzePublicPageStructureSafely and keeps unavailable fields null", async () => {
    const crawlFetch = vi.fn<typeof fetch>(async (url) => {
      const target =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (target.endsWith("/robots.txt"))
        return new Response("", { status: 404 });
      if (target.endsWith("/start")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://redirect.example/final" },
        });
      }
      return new Response(
        "<html><head><title>Final &amp; Page</title></head><body><h1>Final Heading</h1><p>body text</p></body></html>",
        {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        },
      );
    });
    const res = await analyzePublicPageStructureSafely({
      url: "https://redirect.example/start",
      keyword: "final heading",
      fetchFn: crawlFetch,
      minHostSpacingMs: 0,
    });
    expect(res.status).toBe("ok");
    expect(res.finalUrl).toBe("https://redirect.example/final");
    expect(res.features.title).toBe("Final & Page");
    expect(res.rawHtmlArchived).toBe(false);
  });

  it("commits 1 Serper credit and abstains cleanly on empty organic responses", async () => {
    const serperFetch = buildRawSerperFetch({ organic: [], credits: 1 });
    const crawlFetch = buildMockCrawlFetch();
    const res = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "empty serp keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: serperFetch, crawlFetchFn: crawlFetch },
    );
    expect(res.outcomes[0]?.status).toBe("abstained");
    expect(res.outcomes[0]?.record?.abstained).toBe(true);
    expect(res.outcomes[0]?.record?.organicResultCount).toBe(0);
    expect(res.outcomes[0]?.record?.serpClickOpportunityPressure.status).toBe(
      "unverified",
    );
    const spend = await getSerperAccountAndOrgSpendAsync({
      organizationId: orgId,
      accountHash: buildSerperAccountHash(fakeSerperKey),
    });
    expect(spend.account.dailySpent).toBe(1);
    expect(spend.account.dailyUncertain).toBe(0);
  });

  it("tolerates null optional fields and abstains on partial responses with fewer than 5 results", async () => {
    const serperFetch = buildRawSerperFetch({
      organic: [
        {
          position: 1,
          link: "https://one.example/a",
          title: null,
          type: "organic",
        },
        {
          position: null,
          link: "https://two.example/b",
          title: "Two",
          type: null,
        },
        {
          position: 3,
          link: null,
          url: "https://three.example/c",
          title: "Three",
        },
      ],
      credits: null,
      ads: null,
      answerBox: null,
    });
    const crawlFetch = buildMockCrawlFetch();
    const res = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "partial serp keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: serperFetch, crawlFetchFn: crawlFetch },
    );
    expect(res.outcomes[0]?.status).toBe("abstained");
    expect(res.outcomes[0]?.record?.abstained).toBe(true);
    expect(res.outcomes[0]?.record?.organicResultCount).toBe(3);
    expect(res.outcomes[0]?.record?.competitorBreakdown).toHaveLength(3);
    expect(
      res.outcomes[0]?.record?.serpClickOpportunityPressure.featureStates,
    ).toEqual({
      ads: "unverified",
      aiOverview: "unverified",
      localPack: "unverified",
      shopping: "unverified",
      featuredSnippet: "unverified",
      knowledgeGraph: "unverified",
    });
    expect(res.outcomes[0]?.record?.serpClickOpportunityPressure.status).toBe(
      "unverified",
    );
  });

  it("marks only explicitly present SERP features as detected and never fabricates explicitly_absent", async () => {
    const serperFetch = buildRawSerperFetch({
      organic: organicSix(),
      credits: 1,
      ads: [{ title: "Sponsored" }],
      knowledgeGraph: { title: "Brand" },
      answer_box: { answer: "42" },
      shopping: [],
      places: null,
      aiOverview: {},
    });
    const crawlFetch = buildMockCrawlFetch();
    const res = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "featured serp keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: serperFetch, crawlFetchFn: crawlFetch },
    );
    expect(res.outcomes[0]?.status).toBe("calculated_live");
    expect(
      res.outcomes[0]?.record?.serpClickOpportunityPressure.featureStates,
    ).toEqual({
      ads: "detected",
      aiOverview: "unverified",
      localPack: "unverified",
      shopping: "unverified",
      featuredSnippet: "detected",
      knowledgeGraph: "detected",
    });
    expect(res.outcomes[0]?.record?.serpClickOpportunityPressure.status).toBe(
      "partial",
    );
    expect(
      Object.values(
        res.outcomes[0]?.record?.serpClickOpportunityPressure.featureStates ??
          {},
      ),
    ).not.toContain("explicitly_absent");
  });

  it("deduplicates canonical URL variants and skips non-organic, url-only, and invalid rows before scoring", async () => {
    const serperFetch = buildRawSerperFetch({
      organic: [
        { position: 1, link: "https://Alpha.example/guide", title: "Alpha" },
        {
          position: 2,
          link: "https://alpha.example/guide",
          title: "Alpha duplicate",
        },
        { position: 3, link: "https://ROOT.example/", title: "Root" },
        { position: 4, link: "https://root.example", title: "Root duplicate" },
        {
          position: 5,
          link: "https://skip.example/ad",
          title: "Ad",
          type: "ad",
        },
        { position: 6, url: "https://urlonly.example/page", title: "Url Only" },
        { position: 7, link: "javascript:alert(1)", title: "Bad scheme" },
        { position: 8, link: "https://beta.example/other", title: "Beta" },
        { position: 9, link: "https://gamma.example/third", title: "Gamma" },
        { position: 10, link: "https://delta.example/fourth", title: "Delta" },
      ],
      credits: 1,
    });
    const crawlFetch = buildMockCrawlFetch();
    const res = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "dedup canonical keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: serperFetch, crawlFetchFn: crawlFetch },
    );
    expect(res.outcomes[0]?.status).toBe("calculated_live");
    const record = res.outcomes[0]?.record;
    expect(record?.organicResultCount).toBe(6);
    expect(record?.competitorBreakdown.map((row) => row.domain)).toEqual([
      "alpha.example",
      "root.example",
      "urlonly.example",
      "beta.example",
      "gamma.example",
      "delta.example",
    ]);
    const diagnostics = record?.missingEvidenceDiagnostics ?? [];
    expect(
      diagnostics.some((line) => line.includes("duplicate canonical")),
    ).toBe(true);
    expect(diagnostics.some((line) => line.includes("non-organic"))).toBe(true);
    expect(
      diagnostics.some((line) => line.includes("invalid or non-http(s)")),
    ).toBe(true);
  });

  it("preserves valid provider positions and assigns unique fallback ranks for missing, negative, non-finite, and duplicate positions", async () => {
    const serperFetch = buildRawSerperFetch(
      '{"organic":[' +
        '{"position":5,"link":"https://five.example/e","title":"Five"},' +
        '{"link":"https://missing.example/a","title":"Missing"},' +
        '{"position":-3,"link":"https://negative.example/b","title":"Negative"},' +
        '{"position":1e999,"link":"https://infinity.example/c","title":"Infinity"},' +
        '{"position":5,"link":"https://duplicate-rank.example/d","title":"Duplicate Rank"},' +
        '{"position":2,"link":"https://two.example/f","title":"Two"}' +
        '],"credits":1}',
    );
    const crawlFetch = buildMockCrawlFetch();
    const res = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "rank repair keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: serperFetch, crawlFetchFn: crawlFetch },
    );
    expect(res.outcomes[0]?.status).toBe("calculated_live");
    const breakdown = res.outcomes[0]?.record?.competitorBreakdown ?? [];
    expect(breakdown).toHaveLength(6);
    expect(new Set(breakdown.map((row) => row.rank)).size).toBe(6);
    expect(breakdown.every((row) => row.rank >= 1 && row.rank <= 20)).toBe(
      true,
    );
    expect(breakdown.find((row) => row.domain === "five.example")?.rank).toBe(
      5,
    );
    expect(breakdown.find((row) => row.domain === "two.example")?.rank).toBe(2);
  });

  it("marks malformed HTTP 200 JSON as uncertain instead of leaking the reservation", async () => {
    const serperFetch = buildRawSerperFetch(
      "<html><body>not json</body></html>",
    );
    const res = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "malformed json keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: serperFetch, crawlFetchFn: buildMockCrawlFetch() },
    );
    expect(res.outcomes[0]?.status).toBe("failed");
    expect(res.outcomes[0]?.errorMessage).toContain("Malformed Serper JSON");
    const spend = await getSerperAccountAndOrgSpendAsync({
      organizationId: orgId,
      accountHash: buildSerperAccountHash(fakeSerperKey),
    });
    expect(spend.account.dailySpent).toBe(0);
    expect(spend.account.dailyUncertain).toBeGreaterThanOrEqual(1);
  });

  it("marks interrupted requests uncertain and distinguishes released 401 evidence from uncertain 429 and 500 failures", async () => {
    const abortErrorFetch = vi.fn<typeof fetch>(async () => {
      throw new DOMException("Aborted", "AbortError");
    });
    const abortedRes = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "aborted request keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: abortErrorFetch },
    );
    expect(abortedRes.outcomes[0]?.status).toBe("failed");

    const unauthorizedFetch = buildRawSerperFetch(
      JSON.stringify({ message: "Invalid API key" }),
      401,
    );
    const unauthorizedRes = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "unauthorized keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: unauthorizedFetch, crawlFetchFn: buildMockCrawlFetch() },
    );
    expect(unauthorizedRes.outcomes[0]?.status).toBe("failed");

    const rateLimitedFetch = buildRawSerperFetch(
      "<html>rate limited</html>",
      429,
    );
    const rateLimitedRes = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "rate limited keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: rateLimitedFetch, crawlFetchFn: buildMockCrawlFetch() },
    );
    expect(rateLimitedRes.outcomes[0]?.status).toBe("failed");

    const serverErrorFetch = buildRawSerperFetch(
      JSON.stringify({ message: "upstream boom" }),
      500,
    );
    const serverErrorRes = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "server error keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: serverErrorFetch, crawlFetchFn: buildMockCrawlFetch() },
    );
    expect(serverErrorRes.outcomes[0]?.status).toBe("failed");

    const spend = await getSerperAccountAndOrgSpendAsync({
      organizationId: orgId,
      accountHash: buildSerperAccountHash(fakeSerperKey),
    });
    // Abort + bare HTML 429 + HTTP 500 hold uncertain; verified 401 evidence releases.
    expect(spend.account.dailySpent).toBe(0);
    expect(spend.account.dailyUncertain).toBe(3);
  });

  it("scopes pageStructureParsedCount strictly to each keyword's own URLs in multi-keyword batches", async () => {
    let call = 0;
    const distinctSerperFetch = vi.fn<typeof fetch>(async () => {
      call += 1;
      const prefix = call === 1 ? "batch-one" : "batch-two";
      return new Response(
        JSON.stringify({
          organic: Array.from({ length: 5 }, (_, idx) => ({
            position: idx + 1,
            link: `https://${prefix}-${idx}.example/page`,
            title: `Result ${idx + 1}`,
          })),
          credits: 1,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const batch = await calculateNativeKdBatch(
      {
        organizationId: orgId,
        projectId,
        locationCode: 2818,
        languageCode: "en",
        items: [
          { keyword: "batch keyword one" },
          { keyword: "batch keyword two" },
        ],
        confirmQuotaSpend: true,
      },
      {
        serperFetchFn: distinctSerperFetch,
        crawlFetchFn: buildMockCrawlFetch(),
      },
    );
    expect(batch.outcomes).toHaveLength(2);
    expect(batch.outcomes[0]?.record?.organicResultCount).toBe(5);
    expect(batch.outcomes[0]?.record?.pageStructureParsedCount).toBe(5);
    expect(batch.outcomes[1]?.record?.organicResultCount).toBe(5);
    expect(batch.outcomes[1]?.record?.pageStructureParsedCount).toBe(5);
  });
});
