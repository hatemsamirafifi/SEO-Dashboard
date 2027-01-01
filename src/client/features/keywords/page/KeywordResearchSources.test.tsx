import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KeywordResearchSources } from "./KeywordResearchSources";
import type { ResearchDiagnostics } from "@/server/features/keywords/services/research/research";

describe("KeywordResearchSources UI status rendering", () => {
  it("renders distinct labels and reasons for all provider failure and success states", () => {
    const diagnostics: ResearchDiagnostics = {
      requestedMode: "auto",
      threshold: 5,
      coverage: "partial",
      servingProviders: ["seranking", "gsc"],
      sourceAttempts: [
        {
          source: "suggestions",
          provider: "seranking",
          status: "available",
          rowCount: 3,
          nonSeedCount: 2,
          fromCache: true,
        },
        {
          source: "related",
          provider: "seranking",
          status: "no_coverage",
          rowCount: 0,
          nonSeedCount: 0,
        },
        {
          source: "questions",
          provider: "seranking",
          status: "local_budget_limit",
          rowCount: 0,
          nonSeedCount: 0,
          reason: "SERANKING_KEYWORD_RESEARCH_CREDIT_CAP is not configured",
        },
        {
          source: "longtail",
          provider: "seranking",
          status: "credit_limit",
          rowCount: 0,
          nonSeedCount: 0,
        },
        {
          source: "similar",
          provider: "seranking",
          status: "auth_error",
          rowCount: 0,
          nonSeedCount: 0,
        },
        {
          source: "ideas",
          provider: "seranking",
          status: "rate_limited",
          rowCount: 0,
          nonSeedCount: 0,
        },
        {
          source: "autocomplete",
          provider: "serper",
          status: "network_error",
          rowCount: 0,
          nonSeedCount: 0,
          reason: "Network or DNS failure reaching provider; retry shortly",
        },
        {
          source: "google_ads",
          provider: "google_ads",
          status: "skipped",
          rowCount: 0,
          nonSeedCount: 0,
          reason: "Google Ads provider is disabled (GOOGLE_ADS_ENABLED=false)",
        },
        {
          source: "gsc",
          provider: "gsc",
          status: "permission_denied",
          rowCount: 0,
          nonSeedCount: 0,
        },
      ],
    };

    const html = renderToStaticMarkup(
      <KeywordResearchSources diagnostics={diagnostics} />,
    );

    expect(html).toContain("Opportunities found");
    expect(html).toContain("cached");
    expect(html).toContain("No matching opportunities");
    expect(html).toContain("Local budget limit reached");
    expect(html).toContain(
      "SERANKING_KEYWORD_RESEARCH_CREDIT_CAP is not configured",
    );
    expect(html).toContain("Provider credit limit reached");
    expect(html).toContain("Authentication failed");
    expect(html).toContain("Rate limited");
    expect(html).toContain("Network failure");
    expect(html).toContain(
      "Network or DNS failure reaching provider; retry shortly",
    );
    expect(html).toContain("Skipped");
    expect(html).toContain("GOOGLE_ADS_ENABLED=false");
    expect(html).toContain("Permission denied");
  });
});
