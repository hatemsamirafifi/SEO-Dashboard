import { describe, expect, it } from "vitest";
import { runPhase5bMathematicalScaleAudit } from "./phase-5c-scale-audit";

describe("Phase 5C — Mathematical Scale Audit (bounds, ceilings, discontinuities)", () => {
  it("proves rank_aware_weak_adjusted_v1 has supremum 89 (< 89 practical) without stretching scores", () => {
    const audit = runPhase5bMathematicalScaleAudit();
    expect(audit.productionEngineC).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });

    const byId = new Map(audit.auditedModels.map((m) => [m.candidateId, m]));
    const rankAware = byId.get("rank_aware_weak_adjusted_v1")!;
    const weighted = byId.get("weighted_additive_v1")!;
    const quantile = byId.get("quantile_pressure_v1")!;

    // Algebraic suprema verified on exact boundary fixtures:
    expect(rankAware.theoreticalSupremumUnlimitedInputs).toBe(89);
    expect(rankAware.practicalMaxAtProviderCap100IlrAnd10MRefs).toBeLessThan(
      89,
    );
    expect(rankAware.practicalMaxAtProviderCap100IlrAnd10MRefs).toBeGreaterThan(
      84,
    );
    expect(weighted.theoreticalSupremumUnlimitedInputs).toBe(88);
    expect(weighted.practicalMaxAtProviderCap100IlrAnd10MRefs).toBeLessThan(88);
    expect(quantile.theoreticalSupremumUnlimitedInputs).toBe(100);
    expect(quantile.practicalMaxAtProviderCap100IlrAnd10MRefs).toBeGreaterThan(
      95,
    );
    expect(
      quantile.practicalMaxAtProviderCap100IlrAnd10MRefs,
    ).toBeLessThanOrEqual(100);

    // Weak-competitor step jump at threshold crossing (15 -> 16 ILR).
    expect(
      audit.discontinuities.allCompetitorsWeakFlipDelta
        .rank_aware_weak_adjusted_v1,
    ).toBeGreaterThan(15);
    expect(
      audit.discontinuities.coverageThreshold79Vs80Behavior
        .at70PctVerifiedPageCoverage,
    ).toBeNull();
    expect(
      audit.discontinuities.coverageThreshold79Vs80Behavior
        .at80PctVerifiedPageCoverage,
    ).not.toBeNull();

    // Arabic morphological variant normalization increases score cleanly within bounded title weight.
    const arDelta =
      audit.discontinuities.arabicTitleNormalizationSensitivity
        .rank_aware_weak_adjusted_v1;
    expect(arDelta.deltaPoints).toBeCloseTo(8, 1);
  });
});
