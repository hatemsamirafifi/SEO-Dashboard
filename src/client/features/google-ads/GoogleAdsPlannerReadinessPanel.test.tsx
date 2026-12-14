import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

import { evaluateGoogleAdsPlannerReadiness } from "@/server/lib/google-ads-planner-readiness";
import { GoogleAdsPlannerReadinessPanel } from "./GoogleAdsPlannerReadinessPanel";

const ALL_TRUE = {
  googleAdsEnabled: true,
  hasOAuthClient: true,
  hasDeveloperToken: true,
  hasConnection: true,
  cloudApiAccessVerified: true,
  accessLevelVerified: true,
  keywordPlanningPermissionVerified: true,
};

describe("GoogleAdsPlannerReadinessPanel", () => {
  it("renders disabled state cleanly with blockers, guidance, and RTL-safe layout", () => {
    const readiness = evaluateGoogleAdsPlannerReadiness({
      ...ALL_TRUE,
      googleAdsEnabled: false,
      hasConnection: false,
    });
    const html = renderToStaticMarkup(
      <GoogleAdsPlannerReadinessPanel readiness={readiness} />,
    );
    expect(html).toContain('data-testid="google-ads-planner-readiness"');
    expect(html).toContain('data-readiness-state="disabled"');
    expect(html).toContain("Google Ads integration disabled");
    expect(html).toContain("GOOGLE_ADS_ENABLED");
    expect(html).toContain('dir="auto"');
    expect(html).toContain("text-start");
  });

  it("renders access-level guidance and ready state cleanly", () => {
    const unverified = evaluateGoogleAdsPlannerReadiness({
      ...ALL_TRUE,
      accessLevelVerified: false,
    });
    const unverifiedHtml = renderToStaticMarkup(
      <GoogleAdsPlannerReadinessPanel readiness={unverified} />,
    );
    expect(unverifiedHtml).toContain("Google Ads access level not verified");
    expect(unverifiedHtml).toContain("GOOGLE_ADS_PLANNER_ACCESS_LEVEL");

    const ready = evaluateGoogleAdsPlannerReadiness(ALL_TRUE);
    const readyHtml = renderToStaticMarkup(
      <GoogleAdsPlannerReadinessPanel readiness={ready} />,
    );
    expect(readyHtml).toContain('data-readiness-state="ready"');
    expect(readyHtml).toContain("Ready for Keyword Planner");
    expect(readyHtml).toContain("badge-success");
  });
});
