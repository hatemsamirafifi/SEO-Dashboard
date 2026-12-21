import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

import { isSamE2eFixtureMode, resolveSamAccessSetupStatus } from "./samAccess";

afterEach(() => {
  Reflect.deleteProperty(import.meta.env, "VITE_E2E_SAM_FIXTURES");
});

describe("resolveSamAccessSetupStatus", () => {
  it("enables SAM in hosted mode without checking OPENROUTER_API_KEY", () => {
    expect(
      resolveSamAccessSetupStatus({
        isHosted: true,
        isE2eSamFixture: false,
        hasOpenRouterKey: false,
      }),
    ).toEqual({ enabled: true, errorMessage: null });
  });

  it("fails closed in non-E2E self-hosted mode when OPENROUTER_API_KEY is missing", () => {
    const status = resolveSamAccessSetupStatus({
      isHosted: false,
      isE2eSamFixture: false,
      hasOpenRouterKey: false,
    });
    expect(status.enabled).toBe(false);
    expect(status.errorMessage).toContain("OPENROUTER_API_KEY is not set");
  });

  it("enables SAM in isolated E2E fixture mode with OPENROUTER_API_KEY scrubbed", () => {
    expect(
      resolveSamAccessSetupStatus({
        isHosted: false,
        isE2eSamFixture: true,
        hasOpenRouterKey: false,
      }),
    ).toEqual({ enabled: true, errorMessage: null });
  });

  it("keeps SAM disabled in E2E mode without the explicit fixture flag when the key is missing", () => {
    const status = resolveSamAccessSetupStatus({
      isHosted: false,
      isE2eSamFixture: false,
      hasOpenRouterKey: false,
    });
    expect(status.enabled).toBe(false);
    expect(status.errorMessage).toContain("OPENROUTER_API_KEY is not set");
  });

  it("enables SAM in self-hosted mode when OPENROUTER_API_KEY is present", () => {
    expect(
      resolveSamAccessSetupStatus({
        isHosted: false,
        isE2eSamFixture: false,
        hasOpenRouterKey: true,
      }),
    ).toEqual({ enabled: true, errorMessage: null });
  });
});

describe("isSamE2eFixtureMode", () => {
  it("returns false outside Vite e2e mode even when VITE_E2E_SAM_FIXTURES is set", () => {
    expect(import.meta.env.MODE).not.toBe("e2e");
    Reflect.set(import.meta.env, "VITE_E2E_SAM_FIXTURES", "1");
    expect(isSamE2eFixtureMode()).toBe(false);
  });
});
