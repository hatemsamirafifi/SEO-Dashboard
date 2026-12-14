import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeActivationBlockers,
  decryptBrightDataCredentials,
  encryptBrightDataCredentials,
  getBrightDataSettingsView,
  resolveEffectiveBrightDataConfig,
  saveBrightDataSettings,
  testBrightDataConnection,
  type EffectiveBrightDataConfig,
} from "./BrightDataSettingsService";
import { SeoProviderSettingsRepository } from "@/server/features/settings/repositories/SeoProviderSettingsRepository";
import { resetBrightDataMemoryStoreForTests } from "@/server/lib/brightdata/credits";
import { DEFAULT_BRIGHTDATA_KGR_SETTINGS } from "@/server/lib/brightdata/types";

vi.mock(
  "@/server/features/settings/repositories/SeoProviderSettingsRepository",
  () => ({
    SeoProviderSettingsRepository: {
      getProjectProviderSettingsRow: vi.fn(),
      getOrganizationProviderSettingsRow: vi.fn(),
      upsertProjectProviderSettingsRow: vi.fn(),
      upsertOrganizationProviderSettingsRow: vi.fn(),
      deleteProjectProviderSettings: vi.fn(),
      deleteOrganizationProviderSettings: vi.fn(),
    },
  }),
);

vi.mock("@/server/lib/runtime-env", () => ({
  getOptionalEnvValue: vi.fn(async (key: string) => {
    if (key === "AI_CREDENTIALS_ENCRYPTION_KEY")
      return "test-encryption-secret-32-chars!!";
    return undefined;
  }),
}));

const NOW_MS = Date.now();
const FRESH_LIVE_CHECK_AT = new Date(NOW_MS - 86_400_000).toISOString();
const FUTURE_QUOTA_RESET_AT = new Date(NOW_MS + 30 * 86_400_000).toISOString();

/** Full fail-closed activation: every hardening gate satisfied. */
function fullyVerifiedPatch() {
  return {
    verifiedFreeAllowance: 4992,
    billingReconciliationStatus: "verified" as const,
    paidOveragePreventionVerified: true,
    lastValidatedAt: new Date().toISOString(),
    totalMonthlyFreeAllowance: 5000,
    previouslyConfirmedConsumption: 8,
    sharedExternalUsage: 0,
    quotaResetPeriod: "monthly_calendar" as const,
    quotaResetAt: FUTURE_QUOTA_RESET_AT,
    paidOverageEvidenceStatus: "hard_cap_verified" as const,
    paidOverageEvidenceNote:
      "Control Panel: auto-recharge disabled; spend limit stops requests (hard cap).",
    lastLiveCheckAt: FRESH_LIVE_CHECK_AT,
    lastLiveCheckZoneActive: true,
    lastLiveCheckBustAction: "off",
    lastLiveCheckBalance: 0,
  };
}

describe("BrightDataSettingsService", () => {
  beforeEach(() => {
    resetBrightDataMemoryStoreForTests();
    vi.clearAllMocks();
    vi.mocked(
      SeoProviderSettingsRepository.getProjectProviderSettingsRow,
    ).mockResolvedValue(null);
    vi.mocked(
      SeoProviderSettingsRepository.getOrganizationProviderSettingsRow,
    ).mockResolvedValue(null);
  });

  it("defaults to disabled and blocks activation until rotated token, zone, allowance, and verified reconciliation exist", async () => {
    const view = await getBrightDataSettingsView({ organizationId: "org-1" });
    expect(view.configured).toBe(false);
    expect(view.settings.enabled).toBe(false);
    expect(view.settings.cacheTtlSeconds).toBe(2_592_000);
    expect(view.settings.dailyRequestLimit).toBe(100);
    expect(view.settings.monthlyRequestLimit).toBe(3000);
    expect(view.settings.maxBatchSize).toBe(25);
    expect(view.settings.paidOveragePreventionVerified).toBe(false);
    expect(view.activationReady).toBe(false);
    expect(view.activationBlockers.length).toBeGreaterThan(0);
    expect(view.activationBlockers).toContain(
      "Provider-side paid overage & auto-recharge prevention not verified (notification-only $10 limit is not a hard cap).",
    );
    expect(view.activationBlockers).toContain(
      "Verified free-credit evidence timestamp is missing or stale (>30 days old).",
    );
  });

  it("encrypts API token with domain separation and never exposes plaintext in view", async () => {
    let savedCiphertext = "";
    vi.mocked(
      SeoProviderSettingsRepository.upsertOrganizationProviderSettingsRow,
    ).mockImplementation(async (_orgId, _provider, row) => {
      savedCiphertext = row.credentialsCiphertext ?? "";
    });

    await saveBrightDataSettings({
      organizationId: "org-1",
      patch: {
        apiKey: "bd-secret-token-xyz",
        enabled: true,
        zone: "serp_api1",
        ...fullyVerifiedPatch(),
      },
    });

    expect(savedCiphertext).toBeTruthy();
    expect(savedCiphertext).not.toContain("bd-secret-token-xyz");

    vi.mocked(
      SeoProviderSettingsRepository.getOrganizationProviderSettingsRow,
    ).mockResolvedValue({
      provider: "brightdata",
      organizationId: "org-1",
      projectId: null,
      enabled: true,
      circuitBreakerEnabled: true,
      maxRetries: 0,
      priority: null,
      credentialsCiphertext: savedCiphertext,
      updatedAt: "2026-12-07T00:00:00Z",
    });

    const view = await getBrightDataSettingsView({ organizationId: "org-1" });
    expect(view.configured).toBe(true);
    expect(view.apiKeyMasked).toMatch(/^[•*]+.*xyz$/);
    expect(JSON.stringify(view)).not.toContain("bd-secret-token-xyz");
    expect(view.settings.paidOveragePreventionVerified).toBe(true);
    expect(view.settings.lastValidatedAt).toBeTruthy();
    expect(view.activationReady).toBe(true);

    const effective = await resolveEffectiveBrightDataConfig({
      organizationId: "org-1",
    });
    expect(effective.apiKey).toBe("bd-secret-token-xyz");
    expect(effective.settings.zone).toBe("serp_api1");
  });

  it("runs non-billable connection test and surfaces notify-only bust action & open IP allowlist", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof Request
              ? input.url
              : String(input);
        if (url.includes("/zone/get_active_zones")) {
          return new Response(
            JSON.stringify([{ name: "serp_api1", type: "serp" }]),
            { status: 200 },
          );
        }
        if (url.includes("/zone?zone=")) {
          return new Response(
            JSON.stringify({
              ips: ["any"],
              plan: { product: "serp", data_format: "parsed" },
              usage_limit: { value: 10, bust_action: "notify" },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/customer/balance")) {
          return new Response(
            JSON.stringify({
              balance: 5,
              credit: 0,
              prepayment: 0,
              pending_costs: 0,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      });

    const res = await testBrightDataConnection({
      organizationId: "org-1",
      apiKey: "bd-test-key",
      zone: "serp_api1",
    });

    expect(res.ok).toBe(true);
    expect(res.zoneActive).toBe(true);
    expect(res.dataFormat).toBe("parsed");
    expect(res.securityWarning).toContain("any");
    expect(res.paidOverageRisk).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    expect(
      computeActivationBlockers(
        {
          provider: "brightdata",
          configured: false,
          source: "none",
          settings: {
            enabled: false,
            zone: "",
            mode: "cache_only",
            cacheTtlSeconds: 2_592_000,
            dailyRequestLimit: 100,
            monthlyRequestLimit: 3000,
            maxOutboundAttemptsPerDay: 120,
            maxBatchSize: 25,
            automaticRetries: false,
            automaticFallback: false,
            paidOverageProhibited: true,
            paidOveragePreventionVerified: false,
            samCacheOnly: true,
            verifiedFreeAllowance: null,
            billingReconciliationStatus: "pending",
            lastValidatedAt: null,
            freeCreditEvidenceNote: null,
            totalMonthlyFreeAllowance: null,
            previouslyConfirmedConsumption: null,
            sharedExternalUsage: 0,
            quotaResetPeriod: "unknown",
            quotaResetAt: null,
            paidOverageEvidenceStatus: "unverified",
            paidOverageEvidenceNote: null,
            lastLiveCheckAt: null,
            lastLiveCheckZoneActive: false,
            lastLiveCheckBustAction: null,
            lastLiveCheckBalance: null,
          },
        },
        1,
      ).length,
    ).toBeGreaterThanOrEqual(7);
  });

  it("reports hard-cap monthly request limits cleanly when usage_limit bust_action is disable_notify", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof Request
            ? input.url
            : String(input);
      if (url.includes("/zone/get_active_zones")) {
        return new Response(
          JSON.stringify([{ name: "serp_api1", type: "serp" }]),
          { status: 200 },
        );
      }
      if (url.includes("/zone?zone=")) {
        return new Response(
          JSON.stringify({
            ips: ["any"],
            plan: { product: "serp", data_format: "parsed" },
            usage_limit: {
              value: 3000,
              unit: "req",
              cycle: "m",
              bust_action: "disable_notify",
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/customer/balance")) {
        return new Response(
          JSON.stringify({
            balance: 5,
            credit: 0,
            prepayment: 0,
            pending_costs: 0,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const res = await testBrightDataConnection({
      organizationId: "org-1",
      apiKey: "bd-test-key",
      zone: "serp_api1",
    });

    expect(res.ok).toBe(true);
    expect(res.zoneActive).toBe(true);
    expect(res.dataFormat).toBe("parsed");
    expect(res.usageLimitBustAction).toBe("disable_notify");
    expect(res.usageLimitValue).toBe(3000);
    expect(res.usageLimitUnit).toBe("req");
    expect(res.usageLimitCycle).toBe("m");
    expect(res.paidOverageRisk).toBe(false);
    expect(res.paidOverageRiskNote).toBeNull();
  });

  it("clears paid-overage and evidence-age blockers only when verified and fresh, and blocks stale evidence", () => {
    const nowMs = Date.parse("2026-12-07T00:00:00.000Z");
    const baseConfig = (
      overrides: Partial<typeof DEFAULT_BRIGHTDATA_KGR_SETTINGS>,
    ): EffectiveBrightDataConfig => ({
      provider: "brightdata",
      configured: true,
      source: "organization",
      apiKey: "bd-key",
      settings: {
        ...DEFAULT_BRIGHTDATA_KGR_SETTINGS,
        enabled: true,
        zone: "serp_api1",
        verifiedFreeAllowance: 5000,
        billingReconciliationStatus: "verified",
        ...overrides,
      },
    });

    // Unverified overage prevention + missing evidence timestamp.
    const blocked = computeActivationBlockers(
      baseConfig({
        paidOveragePreventionVerified: false,
        lastValidatedAt: null,
      }),
      0,
      nowMs,
    );
    expect(blocked).toContain(
      "Provider-side paid overage & auto-recharge prevention not verified (notification-only $10 limit is not a hard cap).",
    );
    expect(blocked).toContain(
      "Verified free-credit evidence timestamp is missing or stale (>30 days old).",
    );
    // The operator checkbox alone never activates: hard-cap evidence status
    // and live-check blockers remain even with the checkbox ticked.
    expect(blocked).toContain(
      "Paid overage hard-cap evidence status is 'unverified' (operator checkbox alone is not sufficient).",
    );
    expect(blocked).toContain(
      "Fresh non-billable live account check is missing or older than 7 days.",
    );

    // Verified overage prevention but evidence 36 days old (> 30 days).
    const staleBlocked = computeActivationBlockers(
      baseConfig({
        paidOveragePreventionVerified: true,
        lastValidatedAt: "2026-11-01T00:00:00.000Z",
      }),
      0,
      nowMs,
    );
    expect(staleBlocked).toContain(
      "Verified free-credit evidence timestamp is missing or stale (>30 days old).",
    );
    expect(
      staleBlocked.some((b) =>
        b.includes("paid overage & auto-recharge prevention not verified"),
      ),
    ).toBe(false);

    // Verified + fresh evidence (17 days old) with every hardening gate
    // satisfied (hard-cap evidence, fresh live check with a non-notify bust
    // action, complete & consistent quota fields, future reset) clears all.
    const ready = computeActivationBlockers(
      baseConfig({
        paidOveragePreventionVerified: true,
        lastValidatedAt: "2026-11-20T00:00:00.000Z",
        totalMonthlyFreeAllowance: 5000,
        previouslyConfirmedConsumption: 8,
        verifiedFreeAllowance: 4992,
        sharedExternalUsage: 0,
        quotaResetPeriod: "monthly_calendar",
        quotaResetAt: "2027-01-01T00:00:00.000Z",
        paidOverageEvidenceStatus: "hard_cap_verified",
        paidOverageEvidenceNote: "Control Panel hard cap verified.",
        lastLiveCheckAt: "2026-12-01T00:00:00.000Z",
        lastLiveCheckZoneActive: true,
        lastLiveCheckBustAction: "off",
        lastLiveCheckBalance: 0,
      }),
      0,
      nowMs,
    );
    expect(ready).toEqual([]);

    // A notification-only bust action observed live is a hard blocker.
    const notifyBlocked = computeActivationBlockers(
      baseConfig({
        paidOveragePreventionVerified: true,
        lastValidatedAt: "2026-11-20T00:00:00.000Z",
        totalMonthlyFreeAllowance: 5000,
        previouslyConfirmedConsumption: 8,
        verifiedFreeAllowance: 4992,
        quotaResetPeriod: "monthly_calendar",
        quotaResetAt: "2027-01-01T00:00:00.000Z",
        paidOverageEvidenceStatus: "hard_cap_verified",
        paidOverageEvidenceNote: "Control Panel hard cap verified.",
        lastLiveCheckAt: "2026-12-01T00:00:00.000Z",
        lastLiveCheckZoneActive: true,
        lastLiveCheckBustAction: "notify",
        lastLiveCheckBalance: 0,
      }),
      0,
      nowMs,
    );
    expect(notifyBlocked).toContain(
      "Provider usage-limit bust action is 'notify' (a $10/mo notification limit is NOT a hard spending cap).",
    );
  });

  it("persists ONLY the non-billable live-check snapshot from a connection test without enabling the provider", async () => {
    let savedEnabled: boolean | undefined;
    let savedCiphertext = "";
    const seededCiphertext = await encryptBrightDataCredentials({
      apiKey: "bd-live-check-key",
      settings: { enabled: false, zone: "serp_api1" },
    });
    expect(seededCiphertext).toBeTruthy();
    vi.mocked(
      SeoProviderSettingsRepository.getOrganizationProviderSettingsRow,
    ).mockResolvedValue({
      provider: "brightdata",
      organizationId: "org-1",
      projectId: null,
      enabled: false,
      circuitBreakerEnabled: true,
      maxRetries: 0,
      priority: null,
      credentialsCiphertext: seededCiphertext,
      updatedAt: "2026-12-07T00:00:00Z",
    });
    vi.mocked(
      SeoProviderSettingsRepository.upsertOrganizationProviderSettingsRow,
    ).mockImplementation(async (_orgId, _provider, row) => {
      savedEnabled = row.enabled;
      savedCiphertext = row.credentialsCiphertext ?? "";
    });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof Request
              ? input.url
              : String(input);
        if (url.includes("/zone/get_active_zones")) {
          return new Response(
            JSON.stringify([{ name: "serp_api1", type: "serp" }]),
            { status: 200 },
          );
        }
        if (url.includes("/zone?zone=")) {
          return new Response(
            JSON.stringify({
              ips: ["any"],
              plan: { product: "serp", data_format: "parsed" },
              usage_limit: { value: 10, bust_action: "notify" },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/customer/balance")) {
          return new Response(
            JSON.stringify({
              balance: 5,
              credit: 0,
              prepayment: 0,
              pending_costs: 0,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      });

    const res = await testBrightDataConnection({
      organizationId: "org-1",
    });

    // The non-billable snapshot is persisted; the provider stays disabled.
    expect(res.ok).toBe(true);
    expect(res.zoneActive).toBe(true);
    expect(res.paidOverageRisk).toBe(true);
    expect(res.paidOverageRiskNote).toContain("NOT stop paid overage");
    expect(savedEnabled).toBe(false);
    expect(savedCiphertext).toBeTruthy();
    expect(savedCiphertext).not.toContain("bd-live-check-key");
    const persisted = await decryptBrightDataCredentials(savedCiphertext);
    expect(persisted?.settings?.lastLiveCheckAt).toBe(res.checkedAt);
    expect(persisted?.settings?.lastLiveCheckZoneActive).toBe(true);
    expect(persisted?.settings?.lastLiveCheckBustAction).toBe("notify");
    expect(persisted?.settings?.lastLiveCheckBalance).toBe(5);
    expect(persisted?.settings?.enabled).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });
});
