import { describe, expect, it } from "vitest";
import { selectCoherentOfflinePilotManifest } from "./independent-authority-pilot";
import {
  evaluateAuthorityPilotCoverage,
  PILOT_ACCEPTANCE_THRESHOLDS,
} from "./pilot-coverage-report";

function buildTestManifest() {
  return selectCoherentOfflinePilotManifest({
    egyptScopeCount: 2,
    ksaScopeCount: 1,
    evaluatedAt: new Date("2026-12-06T21:00:00.000Z"),
    scopes: [
      {
        organizationId: "org-1",
        projectId: "proj-eg",
        projectName: "Egypt Project",
        keyword: "كلمة مصر 1",
        locationCode: 2818,
        languageCode: "ar",
        device: "desktop",
        runId: "run-1",
        observedAt: "2026-11-01T00:00:00.000Z",
        rows: [
          { position: 1, url: "https://eg-shared.example/page-a" },
          { position: 2, url: "https://eg-only.example/page-b" },
          { position: 3, url: "https://eg-root.example/" },
        ],
      },
      {
        organizationId: "org-1",
        projectId: "proj-eg",
        projectName: "Egypt Project",
        keyword: "كلمة مصر 2",
        locationCode: 2818,
        languageCode: "ar",
        device: "desktop",
        runId: "run-2",
        observedAt: "2026-11-02T00:00:00.000Z",
        rows: [
          { position: 1, url: "https://eg-shared.example/page-a" },
          { position: 2, url: "https://eg-zero.example/page-z" },
        ],
      },
      {
        organizationId: "org-1",
        projectId: "proj-ksa",
        projectName: "KSA Project",
        keyword: "كلمة السعودية",
        locationCode: 2682,
        languageCode: "ar",
        device: "desktop",
        runId: "run-3",
        observedAt: "2026-11-03T00:00:00.000Z",
        rows: [
          { position: 1, url: "https://ksa-missing.example/page-k" },
          { position: 2, url: "https://eg-shared.example/page-a" },
        ],
      },
    ],
  });
}

describe("evaluateAuthorityPilotCoverage", () => {
  it("computes unique vs position-weighted coverage, zero values, duplicates, unexpected targets, breakdowns, reuse, and keeps Engine C blocked", () => {
    const manifest = buildTestManifest();
    expect(manifest.batchTargetUrls).toEqual([
      "https://eg-only.example/page-b",
      "https://eg-shared.example/page-a",
      "https://eg-zero.example/page-z",
      "https://ksa-missing.example/page-k",
    ]);

    const authorityRawResponse = {
      pages: [
        {
          url: "https://eg-shared.example/page-a",
          inlink_rank: 35,
          domain_inlink_rank: 52,
          updated_at: "2026-12-06T18:00:00Z",
        },
        // Duplicate response target (ignored on merge, counted in diagnostics)
        {
          url: "https://eg-shared.example/page-a",
          inlink_rank: 35,
          domain_inlink_rank: 52,
        },
        // Measured numeric 0 must stay 0 (NOT missing)
        {
          url: "https://eg-zero.example/page-z",
          inlink_rank: 0,
          domain_inlink_rank: 0,
        },
        // Partial: page inlink_rank missing while domain_inlink_rank present
        {
          url: "https://eg-only.example/page-b",
          inlink_rank: null,
          domain_inlink_rank: 18,
        },
        // Unexpected unrequested target
        {
          url: "https://unexpected.example/extra",
          inlink_rank: 99,
          domain_inlink_rank: 99,
        },
      ],
    };

    const refdomainsRawResponse = {
      metrics: [
        { target: "https://eg-shared.example/page-a", refdomains: 12 },
        { target: "https://eg-zero.example/page-z", refdomains: 0 },
        { target: "https://eg-only.example/page-b", refdomains: 4 },
      ],
    };

    const report = evaluateAuthorityPilotCoverage({
      manifest,
      authorityRawResponse,
      refdomainsRawResponse,
      fetchedAt: "2026-12-06T21:05:00.000Z",
      organizationId: "org-1",
    });

    // Unique URLs: 4 total (page-a complete, page-z complete with zeros, page-b partial, page-k missing)
    expect(report.uniqueUrlCoverage).toEqual({
      denominator: 4,
      pageAuthorityCount: 2,
      pageAuthorityPct: 50,
      domainAuthorityCount: 3,
      domainAuthorityPct: 75,
      refDomainsCount: 3,
      refDomainsPct: 75,
      completeEvidenceCount: 2,
      completeEvidencePct: 50,
    });

    // Specific-page positions: 6 total (page-a appears 3 times -> complete count = 4: page-a x3 + page-z x1)
    expect(report.specificPositionWeightedCoverage).toMatchObject({
      denominator: 6,
      pageAuthorityCount: 4,
      completeEvidenceCount: 4,
    });
    expect(report.allPositionsCoverageNote).toMatchObject({
      totalOrganicPositions: 7,
      specificPagePositions: 6,
      rootOrNonSpecificPositions: 1,
    });

    // Zero distributions preserve genuine numeric 0
    expect(report.zeroValueDistributions).toMatchObject({
      pageInlinkRankZeroCount: 1,
      domainInlinkRankZeroCount: 1,
      refDomainsZeroCount: 1,
    });

    // Target matching & anomaly diagnostics
    expect(report.targetMatching.missingAuthorityTargets).toEqual([
      "https://ksa-missing.example/page-k",
    ]);
    expect(report.targetMatching.missingRefdomainsTargets).toEqual([
      "https://ksa-missing.example/page-k",
    ]);
    expect(report.targetMatching.duplicateAuthorityResponseTargets).toEqual([
      "https://eg-shared.example/page-a",
    ]);
    expect(report.targetMatching.unexpectedAuthorityTargets).toEqual([
      "https://unexpected.example/extra",
    ]);

    // Regional & per-project breakdowns
    expect(
      report.egyptVsKsaCoverage.egypt2818.uniqueSpecificUrls.denominator,
    ).toBe(3);
    expect(
      report.egyptVsKsaCoverage.saudiArabia2682.uniqueSpecificUrls.denominator,
    ).toBe(2);
    expect(report.perProjectCoverage).toHaveLength(2);
    expect(report.perKeywordSerpCoverage).toHaveLength(3);

    // Shared-URL reuse: 4 complete specific-page positions minus 2 complete unique URLs = 2 reusable occurrences (24 theoretical credits)
    expect(report.sharedUrlReuse).toMatchObject({
      actualCompleteUniqueUrls: 2,
      actualCompleteSpecificPagePositions: 4,
      reusablePositionalOccurrences: 2,
      potentialAvoidedDuplicateUrlLookups: 2,
      potentialAvoidedDuplicateCreditsAt12PerUrl: 24,
      productionCachePopulated: false,
    });

    // Unaltered acceptance thresholds & strict model/retention guards
    expect(report.acceptanceEvaluation.thresholds).toEqual(
      PILOT_ACCEPTANCE_THRESHOLDS,
    );
    expect(report.acceptanceEvaluation.passed.completeUrlEvidence).toBe(false);
    expect(report.retention).toEqual({
      rawPayloadPersisted: false,
      productionCachePopulated: false,
      indefiniteRetentionAdded: false,
      externalAiTransmitted: false,
    });
    expect(report.modelGuard).toEqual({
      engineA: "direct_provider_kd",
      engineB: "cache_only_competition",
      engineC: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
    expect(report.historicalSerpNotice.isHistoricalNonContemporaneous).toBe(
      true,
    );
    expect(report.historicalSerpNotice.serpsRefreshed).toBe(false);
  });

  it("resolves localFetchedAt from the latest post-response completion so it is never earlier than upstream completions", () => {
    const manifest = buildTestManifest();
    const authorityRawResponse = {
      pages: [
        {
          url: "https://eg-shared.example/page-a",
          inlink_rank: 35,
          domain_inlink_rank: 52,
        },
      ],
    };
    const refdomainsRawResponse = {
      metrics: [{ target: "https://eg-shared.example/page-a", refdomains: 12 }],
    };

    const report = evaluateAuthorityPilotCoverage({
      manifest,
      authorityRawResponse,
      refdomainsRawResponse,
      // Startup-captured fetchedAt (22:44:54.060Z) is EARLIER than the actual
      // response completions (22:45:17.461Z / 22:45:20.424Z).
      fetchedAt: "2026-12-06T22:44:54.060Z",
      authorityFetchedAtUtc: "2026-12-06T22:45:17.461Z",
      refdomainsFetchedAtUtc: "2026-12-06T22:45:20.424Z",
      organizationId: "org-1",
    });

    expect(report.localFetchedAt).toBe("2026-12-06T22:45:20.424Z");
    expect(report.measurementTimestamps).toMatchObject({
      providedFetchedAt: "2026-12-06T22:44:54.060Z",
      authorityFetchedAtUtc: "2026-12-06T22:45:17.461Z",
      refdomainsFetchedAtUtc: "2026-12-06T22:45:20.424Z",
      resolvedFetchedAt: "2026-12-06T22:45:20.424Z",
      providerTimestampFabricated: false,
    });
    expect(Date.parse(report.localFetchedAt)).toBeGreaterThanOrEqual(
      Date.parse("2026-12-06T22:45:17.461Z"),
    );
    expect(Date.parse(report.localFetchedAt)).toBeGreaterThanOrEqual(
      Date.parse("2026-12-06T22:45:20.424Z"),
    );

    const firstRow = report.urlRows[0];
    expect(firstRow.localFetchedAt).toBe("2026-12-06T22:45:20.424Z");
    expect(firstRow.authorityFetchedAtUtc).toBe("2026-12-06T22:45:17.461Z");
    expect(firstRow.refdomainsFetchedAtUtc).toBe("2026-12-06T22:45:20.424Z");
    // Upstream omitted its own timestamp: providerTimestamp stays null — never fabricated.
    expect(firstRow.providerTimestamp).toBeNull();
    expect(report.historicalSerpNotice.localFetchedAt).toBe(
      "2026-12-06T22:45:20.424Z",
    );
  });

  it("keeps fetchedAt as the effective measurement timestamp when it is already the latest valid value", () => {
    const manifest = buildTestManifest();
    const authorityRawResponse = {
      pages: [
        {
          url: "https://eg-shared.example/page-a",
          inlink_rank: 35,
          domain_inlink_rank: 52,
        },
      ],
    };
    const refdomainsRawResponse = {
      metrics: [{ target: "https://eg-shared.example/page-a", refdomains: 12 }],
    };

    const report = evaluateAuthorityPilotCoverage({
      manifest,
      authorityRawResponse,
      refdomainsRawResponse,
      fetchedAt: "2026-12-06T22:46:00.000Z",
      authorityFetchedAtUtc: "2026-12-06T22:45:17.461Z",
      refdomainsFetchedAtUtc: "2026-12-06T22:45:20.424Z",
      organizationId: "org-1",
    });

    expect(report.localFetchedAt).toBe("2026-12-06T22:46:00.000Z");
    expect(report.measurementTimestamps.resolvedFetchedAt).toBe(
      "2026-12-06T22:46:00.000Z",
    );
    expect(report.urlRows[0].authorityFetchedAtUtc).toBe(
      "2026-12-06T22:45:17.461Z",
    );
    expect(report.urlRows[0].refdomainsFetchedAtUtc).toBe(
      "2026-12-06T22:45:20.424Z",
    );
  });

  it("falls back to fetchedAt verbatim when no completion timestamp is provided or parses", () => {
    const manifest = buildTestManifest();
    const authorityRawResponse = {
      pages: [
        {
          url: "https://eg-shared.example/page-a",
          inlink_rank: 35,
          domain_inlink_rank: 52,
        },
      ],
    };
    const refdomainsRawResponse = {
      metrics: [{ target: "https://eg-shared.example/page-a", refdomains: 12 }],
    };

    const report = evaluateAuthorityPilotCoverage({
      manifest,
      authorityRawResponse,
      refdomainsRawResponse,
      fetchedAt: "2026-12-06T21:05:00.000Z",
      organizationId: "org-1",
    });
    expect(report.localFetchedAt).toBe("2026-12-06T21:05:00.000Z");
    expect(report.measurementTimestamps).toMatchObject({
      authorityFetchedAtUtc: null,
      refdomainsFetchedAtUtc: null,
      resolvedFetchedAt: "2026-12-06T21:05:00.000Z",
    });
    expect(report.urlRows[0].authorityFetchedAtUtc).toBeNull();
    expect(report.urlRows[0].refdomainsFetchedAtUtc).toBeNull();
  });
});
