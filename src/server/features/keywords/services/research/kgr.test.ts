import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
import {
  executeKgrEnrichment,
  hydrateCachedKgrForRows,
  previewKgrEnrichment,
} from "./kgr";
import { resolveEffectiveBrightDataConfig } from "@/server/features/settings/services/BrightDataSettingsService";
import { resetBrightDataMemoryStoreForTests } from "@/server/lib/brightdata/credits";
import {
  DEFAULT_BRIGHTDATA_KGR_SETTINGS,
  type BrightDataKgrSettings,
} from "@/server/lib/brightdata/types";
import {
  normalizeVolumeProviderSource,
  VOLUME_PROVIDER_UNKNOWN,
} from "@/shared/kgr-volume-provenance";

const FIXED_NOW = new Date("2026-12-10T00:00:00.000Z");

/** Every fail-closed hardening gate satisfied (fresh evidence, hard-cap
 * proof, fresh live check, consistent quota fields, future reset). */
function fullyVerifiedSettings(
  overrides: Partial<BrightDataKgrSettings> = {},
): BrightDataKgrSettings {
  const nowMs = Date.now();
  return {
    ...DEFAULT_BRIGHTDATA_KGR_SETTINGS,
    enabled: true,
    zone: "serp_api1",
    verifiedFreeAllowance: 4992,
    billingReconciliationStatus: "verified",
    paidOveragePreventionVerified: true,
    lastValidatedAt: new Date(nowMs).toISOString(),
    totalMonthlyFreeAllowance: 5000,
    previouslyConfirmedConsumption: 8,
    sharedExternalUsage: 0,
    quotaResetPeriod: "monthly_calendar",
    quotaResetAt: new Date(nowMs + 30 * 86_400_000).toISOString(),
    paidOverageEvidenceStatus: "hard_cap_verified",
    paidOverageEvidenceNote:
      "Control Panel: auto-recharge disabled; spend limit stops requests (hard cap).",
    lastLiveCheckAt: new Date(nowMs - 86_400_000).toISOString(),
    lastLiveCheckZoneActive: true,
    lastLiveCheckBustAction: "off",
    lastLiveCheckBalance: 0,
    ...overrides,
  };
}

const obsMocks = vi.hoisted(() => ({
  getObservationsForProjectKeywords: vi.fn(),
  listObservationsForProject: vi.fn(),
  upsertValidObservation: vi.fn(),
  recordFailedAttemptPreservingLastValid: vi.fn(),
}));

vi.mock(
  "@/server/features/keywords/repositories/KgrObservationRepository",
  () => ({
    KgrObservationRepository: obsMocks,
  }),
);

vi.mock(
  "@/server/features/settings/services/BrightDataSettingsService",
  () => ({
    resolveEffectiveBrightDataConfig: vi.fn(),
  }),
);

vi.mock("@/server/lib/kgr/cache", () => ({
  buildKgrCountCacheKey: vi.fn(async () => "kgr:allintitle:test"),
  getCachedOrStaleKgrCount: vi.fn(async () => null),
  saveCachedKgrCount: vi.fn(async () => undefined),
}));

describe("KGR research service", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FIXED_NOW);
    resetBrightDataMemoryStoreForTests();
    vi.clearAllMocks();
    obsMocks.getObservationsForProjectKeywords.mockResolvedValue([]);
    vi.mocked(resolveEffectiveBrightDataConfig).mockResolvedValue({
      provider: "brightdata",
      configured: true,
      source: "organization",
      apiKey: "bd-key",
      settings: fullyVerifiedSettings(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("recomputes KGR dynamically when search volume updates without refetching count", async () => {
    obsMocks.getObservationsForProjectKeywords.mockResolvedValue([
      {
        id: "obs-1",
        projectId: "proj-1",
        keyword: "لاندسكيب",
        outboundQuery: "allintitle:لاندسكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 20,
        provider: "brightdata",
        observedAt: "2026-12-07T15:11:03.687Z",
        expiresAt: "2027-01-06T15:11:03.687Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: false,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: "2026-12-07T15:11:03.687Z",
        lastErrorReason: null,
        createdAt: "2026-12-07T15:11:03.687Z",
        updatedAt: "2026-12-07T15:11:03.687Z",
      },
    ]);

    const first = await hydrateCachedKgrForRows({
      projectId: "proj-1",
      rows: [
        { keyword: "لاندسكيب", searchVolume: 160, volumeSource: "mangools" },
      ],
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(first.get("لاندسكيب")?.kgr).toBe(0.125);
    expect(first.get("لاندسكيب")?.classification).toBe("GOLDEN");

    // Updated volume recomputes KGR without hitting Bright Data
    const second = await hydrateCachedKgrForRows({
      projectId: "proj-1",
      rows: [
        { keyword: "لاندسكيب", searchVolume: 40, volumeSource: "mangools" },
      ],
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(second.get("لاندسكيب")?.kgr).toBe(0.5);
    expect(second.get("لاندسكيب")?.classification).toBe("MODERATE");
  });

  it("exposes preview counts, excludes missing/outside-range volumes, and gates live execution behind confirmation", async () => {
    const preview = await previewKgrEnrichment(
      {
        projectId: "proj-1",
        items: [
          { keyword: "لاندسكيب", searchVolume: 160 },
          { keyword: "شركة بلا حجم", searchVolume: null },
          { keyword: "ملاعب البادل", searchVolume: 1300 },
        ],
        locationCode: 2818,
        languageCode: "ar",
      },
      { organizationId: "org-1" },
    );

    expect(preview.selectedCount).toBe(3);
    expect(preview.eligibleCount).toBe(1);
    expect(preview.missingVolumeExclusions).toBe(1);
    expect(preview.outsideRangeExclusions).toBe(1);
    expect(preview.estimatedUpstreamAttempts).toBe(1);
    expect(preview.maxPossibleCreditConsumption).toBe(1);
    expect(preview.canExecute).toBe(true);
    expect(preview.confirmationToken).toBeTruthy();

    // Calling without confirmation token blocks
    const unconfirmed = await executeKgrEnrichment(
      {
        projectId: "proj-1",
        items: [{ keyword: "لاندسكيب", searchVolume: 160 }],
        locationCode: 2818,
        languageCode: "ar",
        confirmedByUser: false,
      },
      { organizationId: "org-1" },
    );
    expect(unconfirmed.creditsConsumed).toBe(0);
    expect(unconfirmed.blockedStatus).toBe("NOT_CHECKED");

    // Confirmed live execution succeeds using mocked fetch and stores observation
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          general: {
            query: "allintitle:لاندسكيب",
            detected_query: "allintitle:لاندسكيب",
            results_cnt: 75,
            language: "ar",
            country_code: "EG",
            country: "مصر",
            mobile: false,
          },
          organic: [],
        }),
        { status: 200 },
      ),
    );

    const execRes = await executeKgrEnrichment(
      {
        projectId: "proj-1",
        items: [{ keyword: "لاندسكيب", searchVolume: 160 }],
        locationCode: 2818,
        languageCode: "ar",
        confirmedByUser: true,
        confirmationToken: preview.confirmationToken,
        fetchImpl: mockFetch,
      },
      { organizationId: "org-1" },
    );

    expect(execRes.creditsConsumed).toBe(1);
    expect(execRes.upstreamAttempts).toBe(1);
    expect(execRes.results[0]?.kgr.kgr).toBe(0.46875);
    expect(execRes.results[0]?.kgr.classification).toBe("MODERATE");
    expect(obsMocks.upsertValidObservation).toHaveBeenCalledTimes(1);
  });

  it("preserves prior valid observation as STALE when refresh returns empty HTTP 200", async () => {
    obsMocks.getObservationsForProjectKeywords.mockResolvedValue([
      {
        id: "obs-1",
        projectId: "proj-1",
        keyword: "نجيل صناعي للحوائط",
        outboundQuery: "allintitle:نجيل صناعي للحوائط",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 40,
        provider: "brightdata",
        observedAt: "2026-11-01T00:00:00Z",
        expiresAt: "2026-12-01T00:00:00Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: true,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: "2026-11-01T00:00:00Z",
        lastErrorReason: null,
        createdAt: "2026-11-01T00:00:00Z",
        updatedAt: "2026-11-01T00:00:00Z",
      },
    ]);

    const preview = await previewKgrEnrichment(
      {
        projectId: "proj-1",
        items: [{ keyword: "نجيل صناعي للحوائط", searchVolume: 170 }],
        locationCode: 2818,
        languageCode: "ar",
        forceRefresh: true,
      },
      { organizationId: "org-1" },
    );

    const empty200Fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 200 }));

    const res = await executeKgrEnrichment(
      {
        projectId: "proj-1",
        items: [{ keyword: "نجيل صناعي للحوائط", searchVolume: 170 }],
        locationCode: 2818,
        languageCode: "ar",
        forceRefresh: true,
        confirmedByUser: true,
        confirmationToken: preview.confirmationToken,
        fetchImpl: empty200Fetch,
      },
      { organizationId: "org-1" },
    );

    expect(res.blockedStatus).toBe("BILLING_UNCERTAIN");
    expect(res.results[0]?.kgr.status).toBe("STALE");
    expect(res.results[0]?.kgr.allintitleCount).toBe(40);
    expect(
      obsMocks.recordFailedAttemptPreservingLastValid,
    ).toHaveBeenCalledTimes(1);
    expect(obsMocks.upsertValidObservation).not.toHaveBeenCalled();
  });

  it("blocks live KGR execution when paid-overage prevention is unverified or free-credit evidence is stale", async () => {
    vi.mocked(resolveEffectiveBrightDataConfig).mockResolvedValue({
      provider: "brightdata",
      configured: true,
      source: "organization",
      apiKey: "bd-key",
      settings: fullyVerifiedSettings({
        paidOveragePreventionVerified: false,
      }),
    });

    const unverifiedPreview = await previewKgrEnrichment(
      {
        projectId: "proj-1",
        items: [{ keyword: "لاندسكيب", searchVolume: 160 }],
        locationCode: 2818,
        languageCode: "ar",
      },
      { organizationId: "org-1" },
    );
    expect(unverifiedPreview.canExecute).toBe(false);
    expect(unverifiedPreview.blockedStatus).toBe("BILLING_UNCERTAIN");
    expect(unverifiedPreview.blockedReason).toContain(
      "paid overage and auto-recharge prevention is not verified",
    );
    expect(unverifiedPreview.confirmationToken).toBeNull();

    // Stale free-credit evidence (>30 days old) also fails closed.
    vi.mocked(resolveEffectiveBrightDataConfig).mockResolvedValue({
      provider: "brightdata",
      configured: true,
      source: "organization",
      apiKey: "bd-key",
      settings: fullyVerifiedSettings({
        lastValidatedAt: new Date(Date.now() - 31 * 86_400_000).toISOString(),
      }),
    });

    const stalePreview = await previewKgrEnrichment(
      {
        projectId: "proj-1",
        items: [{ keyword: "لاندسكيب", searchVolume: 160 }],
        locationCode: 2818,
        languageCode: "ar",
      },
      { organizationId: "org-1" },
    );
    expect(stalePreview.canExecute).toBe(false);
    expect(stalePreview.blockedStatus).toBe("BILLING_UNCERTAIN");
    expect(stalePreview.blockedReason).toContain(
      "missing or stale (>30 days old)",
    );
    expect(stalePreview.confirmationToken).toBeNull();
  });

  it("never reports the keyword_metrics storage table as an upstream volume provider", async () => {
    // Storage locations are never upstream providers: a stored volume
    // without verified provenance reports UNKNOWN truthfully.
    expect(
      normalizeVolumeProviderSource("keyword_metrics", { hasVolume: true }),
    ).toBe(VOLUME_PROVIDER_UNKNOWN);
    expect(normalizeVolumeProviderSource("keyword_metrics")).toBeNull();
    expect(normalizeVolumeProviderSource(null)).toBeNull();
    // Verified upstream providers pass through truthfully.
    expect(normalizeVolumeProviderSource("mangools")).toBe("mangools");
    expect(normalizeVolumeProviderSource("google_ads_planner")).toBe(
      "google_ads_planner",
    );
    expect(normalizeVolumeProviderSource("seranking")).toBe("seranking");

    // Hydration only echoes a verified upstream source handed in by the
    // truthful provenance resolvers — never a storage table name.
    const map = await hydrateCachedKgrForRows({
      projectId: "proj-1",
      rows: [
        {
          keyword: "لاندسكيب",
          searchVolume: 160,
          volumeSource: "mangools",
        },
      ],
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(map.get("لاندسكيب")?.volumeProvenance?.source).toBe("mangools");
    expect(map.get("لاندسكيب")?.volumeProvenance?.source).not.toBe(
      "keyword_metrics",
    );
  });

  it("recomputes cached KGR for a missing-volume row using local keyword_metrics fallback when available", async () => {
    obsMocks.getObservationsForProjectKeywords.mockResolvedValue([
      {
        id: "obs-seed",
        projectId: "proj-1",
        keyword: "شركات لاند سكيب",
        outboundQuery: "allintitle:شركات لاند سكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 291,
        provider: "brightdata",
        observedAt: "2026-12-07T15:12:00.000Z",
        expiresAt: "2027-01-06T15:12:00.000Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: false,
        lastAttemptStatus: "HISTORICAL_PILOT_IMPORT",
        lastAttemptAt: "2026-12-07T15:12:00.000Z",
        lastErrorReason: null,
        createdAt: "2026-12-07T15:12:00.000Z",
        updatedAt: "2026-12-07T15:12:00.000Z",
      },
    ]);
    const { KeywordResearchRepository } =
      await import("@/server/features/keywords/repositories/KeywordResearchRepository");
    const spy = vi
      .spyOn(KeywordResearchRepository, "getLatestCachedVolumesForKeywords")
      .mockResolvedValue([
        {
          keyword: "شركات لاند سكيب",
          searchVolume: 90,
          fetchedAt: "2026-11-11T21:58:23.291Z",
        },
      ]);

    const map = await hydrateCachedKgrForRows({
      projectId: "proj-1",
      rows: [{ keyword: "شركات لاند سكيب", searchVolume: null }],
      locationCode: 2818,
      languageCode: "ar",
    });
    spy.mockRestore();

    const item = map.get("شركات لاند سكيب");
    expect(item?.status).toBe("AVAILABLE");
    expect(item?.allintitleCount).toBe(291);
    expect(item?.monthlySearchVolume).toBe(90);
    expect(item?.kgr).toBeCloseTo(291 / 90);
    expect(item?.classification).toBe("HIGH_COMPETITION");
    // Never emits storage location name; falls back to UNKNOWN without verified upstream provenance.
    expect(item?.volumeProvenance?.source).toBe(VOLUME_PROVIDER_UNKNOWN);
  });

  it("enforces exact observation expiry and volume-freshness boundaries deterministically", async () => {
    const obs = {
      id: "obs-boundary",
      projectId: "proj-1",
      keyword: "لاندسكيب",
      outboundQuery: "allintitle:لاندسكيب",
      countryCode: "eg",
      locationCode: 2818,
      languageCode: "ar",
      searchEngine: "google",
      device: "desktop",
      allintitleCount: 20,
      provider: "brightdata",
      observedAt: "2026-12-07T15:11:03.687Z",
      expiresAt: "2027-01-06T15:11:03.687Z",
      confidence: "medium",
      validationStatus: "AVAILABLE",
      providerAccountHash: "hash",
      querySemanticsVersion: "v1-unquoted-allintitle",
      isStale: false,
      lastAttemptStatus: "AVAILABLE",
      lastAttemptAt: "2026-12-07T15:11:03.687Z",
      lastErrorReason: null,
      createdAt: "2026-12-07T15:11:03.687Z",
      updatedAt: "2026-12-07T15:11:03.687Z",
    };
    obsMocks.getObservationsForProjectKeywords.mockResolvedValue([obs]);

    // 1ms before observation expiry -> AVAILABLE
    vi.setSystemTime(new Date("2027-01-06T15:11:03.686Z"));
    const beforeExpiry = await hydrateCachedKgrForRows({
      projectId: "proj-1",
      rows: [
        {
          keyword: "لاندسكيب",
          searchVolume: 160,
          volumeSource: "mangools",
          volumeObservedAt: "2027-01-01T00:00:00.000Z",
        },
      ],
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(beforeExpiry.get("لاندسكيب")?.status).toBe("AVAILABLE");

    // Exact expiry instant (expMs <= nowMs) -> STALE
    vi.setSystemTime(new Date("2027-01-06T15:11:03.687Z"));
    const atExpiry = await hydrateCachedKgrForRows({
      projectId: "proj-1",
      rows: [
        {
          keyword: "لاندسكيب",
          searchVolume: 160,
          volumeSource: "mangools",
          volumeObservedAt: "2027-01-01T00:00:00.000Z",
        },
      ],
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(atExpiry.get("لاندسكيب")?.status).toBe("STALE");

    // Volume freshness boundaries (30d fresh, 31d-90d aging, 91d stale)
    const obsFarFuture = { ...obs, expiresAt: "2028-01-01T00:00:00.000Z" };
    obsMocks.getObservationsForProjectKeywords.mockResolvedValue([
      obsFarFuture,
    ]);
    const checkFreshness = async (nowIso: string) => {
      vi.setSystemTime(new Date(nowIso));
      const map = await hydrateCachedKgrForRows({
        projectId: "proj-1",
        rows: [
          {
            keyword: "لاندسكيب",
            searchVolume: 160,
            volumeSource: "mangools",
            volumeObservedAt: "2026-11-10T00:00:00.000Z",
          },
        ],
        locationCode: 2818,
        languageCode: "ar",
      });
      return map.get("لاندسكيب");
    };

    const at30d = await checkFreshness("2026-12-10T00:00:00.000Z");
    expect(at30d?.volumeProvenance?.freshness).toBe("fresh");
    expect(at30d?.status).toBe("AVAILABLE");

    const at31d = await checkFreshness("2026-12-11T00:00:00.000Z");
    expect(at31d?.volumeProvenance?.freshness).toBe("aging");
    expect(at31d?.status).toBe("AVAILABLE");

    const at90d = await checkFreshness("2027-02-08T00:00:00.000Z");
    expect(at90d?.volumeProvenance?.freshness).toBe("aging");
    expect(at90d?.status).toBe("AVAILABLE");

    const at91d = await checkFreshness("2027-02-09T00:00:00.000Z");
    expect(at91d?.volumeProvenance?.freshness).toBe("stale");
    expect(at91d?.status).toBe("STALE");
  });
});

describe("KGR research service timer restoration", () => {
  it("restores real timers after suite tests", () => {
    expect(vi.isFakeTimers()).toBe(false);
  });
});
