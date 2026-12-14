import { describe, expect, it } from "vitest";
import {
  authorizedSeRankingUrlCacheEntrySchema,
  authorizedSeRankingUrlCachePolicySchema,
  createDisabledSeRankingUrlCacheDesign,
  evaluateConceptualIndependentKdContract,
  independentKdEvidenceInputSchema,
  INDEPENDENT_KD_EVIDENCE_CATEGORIES,
  SERANKING_URL_AUTHORITY_METRIC_NAMES,
  SERANKING_URL_AUTHORITY_NOT_EQUIVALENT_TO,
} from "./independent-kd-contracts";
import {
  createIndependentKdValidationPlan,
  independentKdValidationPlanSchema,
} from "./independent-kd-validation-plan";

function sampleCacheEntry(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    organizationId: "org-kd-contracts",
    permittedProjectIds: ["proj-1", "proj-2"],
    accountKey: "fp-url-cache-alpha-0001",
    requestedUrl: "https://eg-shared.example/page-a",
    canonicalUrl: "https://eg-shared.example/page-a",
    metricNames: [...SERANKING_URL_AUTHORITY_METRIC_NAMES],
    metrics: {
      seranking_inlink_rank: 0,
      seranking_domain_inlink_rank: 52,
      seranking_refdomains_url: null,
    },
    notEquivalentTo: [...SERANKING_URL_AUTHORITY_NOT_EQUIVALENT_TO],
    localFetchedAtUtc: "2026-12-06T22:45:20.424Z",
    authorityFetchedAtUtc: "2026-12-06T22:45:17.461Z",
    refdomainsFetchedAtUtc: "2026-12-06T22:45:20.424Z",
    providerMeasuredAtUtc: null,
    approvedRetentionSeconds: null,
    expiresAtUtc: "2026-12-13T22:45:20.424Z",
    batchDeduplicatedAgainst: ["https://eg-shared.example/page-a"],
    ...overrides,
  };
}

function fullEvidenceInput() {
  return {
    organizationId: "org-kd-contracts",
    keyword: "كلمة مفتاحية",
    locationCode: 2818,
    languageCode: "ar",
    serpSnapshotAgeDays: 34.5,
    authorityFetchedAtUtc: "2026-12-06T22:45:20.424Z",
    pageLevelLinkStrength: {
      metricName: "seranking_inlink_rank" as const,
      requestedCount: 44,
      measuredCount: 44,
      numericZeroCount: 9,
    },
    domainLevelLinkStrength: {
      metricName: "seranking_domain_inlink_rank" as const,
      requestedCount: 44,
      measuredCount: 44,
      numericZeroCount: 2,
    },
    referringDomainDistribution: {
      metricName: "seranking_refdomains_url" as const,
      requestedCount: 44,
      measuredCount: 44,
      numericZeroCount: 6,
    },
    rankingCompetitorConcentration: {
      serpPositionsEvaluated: 192,
      distinctCompetitorDomains: 61,
    },
    searchIntent: { intentLabels: ["informational", "commercial"] },
    titleRelevance: { evaluatedTitleCount: 192, exactTargetMatchCount: 161 },
    evidenceCoverage: { completeEvidencePct: 100, exactTargetMatchPct: 100 },
  };
}

function emptyEvidenceInput() {
  return {
    organizationId: "org-kd-contracts",
    keyword: "كلمة بدون أدلة",
    serpSnapshotAgeDays: null,
    authorityFetchedAtUtc: null,
    pageLevelLinkStrength: null,
    domainLevelLinkStrength: null,
    referringDomainDistribution: null,
    rankingCompetitorConcentration: null,
    searchIntent: null,
    titleRelevance: null,
    evidenceCoverage: { completeEvidencePct: null, exactTargetMatchPct: null },
  };
}

describe("authorized SE Ranking shared URL authority cache design contract", () => {
  it("creates a disabled, unpopulated, unlicensed design with hard guard flags", () => {
    const design = createDisabledSeRankingUrlCacheDesign();

    expect(authorizedSeRankingUrlCachePolicySchema.parse(design)).toEqual(
      design,
    );
    expect(design.cacheName).toBe("seranking_shared_url_authority");
    expect(design.status).toBe("disabled_pending_written_authorization");
    expect(design.guard).toEqual({
      productionCacheEnabled: false,
      populated: false,
      writtenConfirmationReceived: false,
      technicalTtlIsNotLicensingAuthorization: true,
    });
    expect(design.retention).toMatchObject({
      approvedRetentionSeconds: null,
      allowExpiredServing: false,
      failClosedOnExpiredEvidence: true,
    });
    expect(design.scope).toMatchObject({
      organizationIdRequired: true,
      permittedProjectIdsRequired: true,
      accountKeyRequired: true,
      crossOrganizationSharingAllowed: false,
    });
    expect(design.metrics.names).toEqual([
      "seranking_inlink_rank",
      "seranking_domain_inlink_rank",
      "seranking_refdomains_url",
    ]);
    expect(design.metrics.notEquivalentTo).toEqual([
      "moz_pa",
      "moz_da",
      "mangools_lps",
    ]);
    expect(design.conflictDetection.semantics).toBe(
      "resolveSharedUrlAuthorityEvidence",
    );
    expect(design.conflictDetection.conflictingMetricValues).toBe(
      "surfaced_explicitly_never_silently_overwritten",
    );
    expect(design.creditEstimation).toEqual({
      backlinksAuthorityPerUrl: 10,
      backlinksRefdomainsCountPerUrl: 2,
      combinedPerUrl: 12,
    });
    expect(design.refresh).toEqual({
      explicitRefreshConfirmationRequired: true,
      automaticRefreshEnabled: false,
    });
    expect(design.invalidationTriggers).toContain(
      "credential_rotated_account_key_changed",
    );
    expect(design.invalidationTriggers).toContain(
      "unexpected_over_consumption",
    );
  });

  it("rejects a design that silently enables production caching or licensed retention", () => {
    const design = createDisabledSeRankingUrlCacheDesign();
    expect(
      authorizedSeRankingUrlCachePolicySchema.safeParse({
        ...design,
        guard: { ...design.guard, productionCacheEnabled: true },
      }).success,
    ).toBe(false);
    expect(
      authorizedSeRankingUrlCachePolicySchema.safeParse({
        ...design,
        guard: { ...design.guard, populated: true },
      }).success,
    ).toBe(false);
    expect(
      authorizedSeRankingUrlCachePolicySchema.safeParse({
        ...design,
        retention: { ...design.retention, allowExpiredServing: true },
      }).success,
    ).toBe(false);
    expect(
      authorizedSeRankingUrlCachePolicySchema.safeParse({
        ...design,
        retention: { ...design.retention, approvedRetentionSeconds: 86400 },
      }).success,
    ).toBe(false);
  });

  it("validates cache entries with exact URL identity, scoped access, timestamps, and null retention", () => {
    const parsed =
      authorizedSeRankingUrlCacheEntrySchema.parse(sampleCacheEntry());

    // Missing (null) vs numeric 0 stay distinct.
    expect(parsed.metrics.seranking_inlink_rank).toBe(0);
    expect(parsed.metrics.seranking_domain_inlink_rank).toBe(52);
    expect(parsed.metrics.seranking_refdomains_url).toBeNull();
    expect(parsed.approvedRetentionSeconds).toBeNull();
    expect(parsed.expiresAtUtc).toBe("2026-12-13T22:45:20.424Z");
    expect(parsed.providerMeasuredAtUtc).toBeNull();
    expect(parsed.requestedUrl).toBe(parsed.canonicalUrl);
    expect(parsed.permittedProjectIds).toEqual(["proj-1", "proj-2"]);
    expect(parsed.accountKey).toBe("fp-url-cache-alpha-0001");
  });

  it("rejects malformed cache entries (unauthorized retention, missing scope, fabricated identity)", () => {
    const invalidEntries = [
      sampleCacheEntry({ approvedRetentionSeconds: 3600 }),
      sampleCacheEntry({ organizationId: "" }),
      sampleCacheEntry({ accountKey: "" }),
      sampleCacheEntry({ permittedProjectIds: [], organizationId: "org-x" }),
      sampleCacheEntry({ canonicalUrl: "" }),
      sampleCacheEntry({ localFetchedAtUtc: "" }),
      sampleCacheEntry({ expiresAtUtc: "" }),
      sampleCacheEntry({ metricNames: ["seranking_inlink_rank"] }),
      sampleCacheEntry({ notEquivalentTo: ["moz_pa", "moz_da"] }),
      sampleCacheEntry({
        metrics: {
          seranking_inlink_rank: -3,
          seranking_domain_inlink_rank: 1,
          seranking_refdomains_url: 1,
        },
      }),
      sampleCacheEntry({
        notEquivalentTo: ["moz_pa", "moz_da", "mangools_lps", "moz_spam_score"],
      }),
    ];
    for (const entry of invalidEntries) {
      expect(
        authorizedSeRankingUrlCacheEntrySchema.safeParse(entry).success,
      ).toBe(false);
    }
  });
});

describe("evaluateConceptualIndependentKdContract", () => {
  it("models all 8 evidence categories with full evidence but stays inactive_blocked with no numeric KD", () => {
    const contract =
      evaluateConceptualIndependentKdContract(fullEvidenceInput());

    expect(contract.status).toBe("inactive_blocked");
    expect(contract.activationAllowed).toBe(false);
    expect(contract.numericKd).toBeNull();
    expect(contract.weightsFitted).toBe(false);
    expect(contract.modelTrained).toBe(false);
    expect(contract.mangoolsCalibrationProhibited).toBe(true);
    expect(contract.licensingGate).toEqual({
      status: "blocked_pending_written_confirmation",
      writtenConfirmationReceived: false,
    });

    expect(contract.categories).toHaveLength(8);
    expect(contract.categories.map((category) => category.category)).toEqual([
      ...INDEPENDENT_KD_EVIDENCE_CATEGORIES,
    ]);
    for (const category of contract.categories) {
      expect(category.evidenceStatus).toBe("evidence_present");
      expect(category.numericScore).toBeNull();
      expect(category.fittedWeight).toBeNull();
      expect(category.notes.length).toBeGreaterThan(0);
    }
    expect(contract.categories[0].notes).toContain(
      "never inferred from seranking_domain_inlink_rank",
    );
    expect(contract.categories[0].notes).toContain(
      "never proves a page is easy to outrank",
    );
  });

  it("stays inactive_blocked with missing evidence and never activates", () => {
    const contract =
      evaluateConceptualIndependentKdContract(emptyEvidenceInput());

    expect(contract.status).toBe("inactive_blocked");
    expect(contract.activationAllowed).toBe(false);
    expect(contract.numericKd).toBeNull();
    for (const category of contract.categories) {
      expect(category.evidenceStatus).toBe("evidence_missing");
      expect(category.numericScore).toBeNull();
      expect(category.fittedWeight).toBeNull();
    }
  });

  it("distinguishes partial evidence per category without scoring anything", () => {
    const contract = evaluateConceptualIndependentKdContract({
      ...fullEvidenceInput(),
      pageLevelLinkStrength: {
        metricName: "seranking_inlink_rank",
        requestedCount: 44,
        measuredCount: 0,
        numericZeroCount: 0,
      },
      searchIntent: { intentLabels: [] },
      serpSnapshotAgeDays: null,
      authorityFetchedAtUtc: null,
    });

    const byCategory = new Map(
      contract.categories.map((category) => [
        category.category,
        category.evidenceStatus,
      ]),
    );
    expect(byCategory.get("page_level_link_strength")).toBe("evidence_missing");
    expect(byCategory.get("search_intent")).toBe("evidence_missing");
    expect(byCategory.get("evidence_freshness")).toBe("evidence_missing");
    expect(byCategory.get("domain_level_link_strength")).toBe(
      "evidence_present",
    );
    expect(contract.numericKd).toBeNull();
    expect(contract.status).toBe("inactive_blocked");
  });

  it("rejects malformed evidence input at the Zod boundary", () => {
    const invalid = [
      { ...fullEvidenceInput(), keyword: "" },
      {
        ...fullEvidenceInput(),
        pageLevelLinkStrength: {
          metricName: "seranking_inlink_rank",
          requestedCount: 10,
          measuredCount: 11,
          numericZeroCount: 0,
        },
      },
      {
        ...fullEvidenceInput(),
        pageLevelLinkStrength: {
          metricName: "seranking_inlink_rank",
          requestedCount: 10,
          measuredCount: 5,
          numericZeroCount: 6,
        },
      },
      {
        ...fullEvidenceInput(),
        titleRelevance: { evaluatedTitleCount: 10, exactTargetMatchCount: 11 },
      },
      {
        ...fullEvidenceInput(),
        evidenceCoverage: {
          completeEvidencePct: 140,
          exactTargetMatchPct: 100,
        },
      },
      {
        ...fullEvidenceInput(),
        pageLevelLinkStrength: {
          metricName: "moz_pa" as "seranking_inlink_rank",
          requestedCount: 10,
          measuredCount: 10,
          numericZeroCount: 0,
        },
      },
    ];
    for (const input of invalid) {
      expect(independentKdEvidenceInputSchema.safeParse(input).success).toBe(
        false,
      );
      expect(() =>
        evaluateConceptualIndependentKdContract(input as never),
      ).toThrow();
    }
  });
});

describe("createIndependentKdValidationPlan (conceptual, non-activated)", () => {
  it("specifies all 10 validation dimensions without numeric scoring, fitted weights, or Mangools calibration", () => {
    const plan = createIndependentKdValidationPlan();
    expect(independentKdValidationPlanSchema.parse(plan)).toEqual(plan);

    expect(plan.status).toBe("inactive_blocked");
    expect(plan.activationAllowed).toBe(false);
    expect(plan.numericKd).toBeNull();
    expect(plan.weightsFitted).toBe(false);
    expect(plan.modelTrained).toBe(false);
    expect(plan.inventedAccuracyResultsProhibited).toBe(true);
    expect(plan.mangoolsCalibrationProhibited).toBe(true);
    expect(plan.productionCacheEnabled).toBe(false);
    expect(plan.licensingGate).toEqual({
      status: "blocked_pending_written_confirmation",
      writtenConfirmationReceived: false,
    });

    expect(
      plan.contemporaneousEvidence.rejectStaleSerpCombinedWithFreshAuthority,
    ).toBe(true);
    expect(
      plan.marketAndLanguageDiversity.markets.map((m) => m.locationCode),
    ).toEqual([2818, 2682]);
    expect(
      plan.topicClusters.minimumIndependentClusters,
    ).toBeGreaterThanOrEqual(5);
    expect(
      plan.rootUrlHandling
        .disallowDomainAuthoritySubstitutionForMissingPageAuthority,
    ).toBe(true);
    expect(
      plan.missingValueAbstention.abstainWithNullKdBelowCoverageFloor,
    ).toBe(true);
    expect(plan.providerIndexLimitations.nonEquivalenceDeclared).toEqual([
      "moz_pa",
      "moz_da",
      "mangools_lps",
    ]);
    expect(
      plan.groupedValidationAntiLeakage.preventSharedRankingUrlAcrossSplits,
    ).toBe(true);
    expect(plan.independentHumanAssessments.hideMangoolsKdFromRaters).toBe(
      true,
    );
    expect(plan.longitudinalRankingOutcomes.observationWindowsDays).toEqual([
      30, 90, 180,
    ]);
    expect(plan.explainabilityAndConfidence.allowOpaqueSingleNumberScore).toBe(
      false,
    );
    expect(plan.explainabilityAndConfidence.categories).toHaveLength(8);
  });

  it("rejects tampering that enables Engine C, fits weights, enables production caching, or permits Mangools calibration", () => {
    const plan = createIndependentKdValidationPlan();
    expect(
      independentKdValidationPlanSchema.safeParse({ ...plan, status: "active" })
        .success,
    ).toBe(false);
    expect(
      independentKdValidationPlanSchema.safeParse({
        ...plan,
        activationAllowed: true,
      }).success,
    ).toBe(false);
    expect(
      independentKdValidationPlanSchema.safeParse({ ...plan, numericKd: 42 })
        .success,
    ).toBe(false);
    expect(
      independentKdValidationPlanSchema.safeParse({
        ...plan,
        weightsFitted: true,
      }).success,
    ).toBe(false);
    expect(
      independentKdValidationPlanSchema.safeParse({
        ...plan,
        mangoolsCalibrationProhibited: false,
      }).success,
    ).toBe(false);
    expect(
      independentKdValidationPlanSchema.safeParse({
        ...plan,
        productionCacheEnabled: true,
      }).success,
    ).toBe(false);
  });
});
