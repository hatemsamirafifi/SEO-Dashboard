import { describe, expect, it } from "vitest";
import {
  evaluateContinuousWeakRankAwareExperiment,
  runContinuousWeakSensitivityExperiment,
  scoreContinuousWeakness01,
} from "./phase-5d-sensitivity";
import { buildValidSerpInput } from "./phase-5b-test-fixtures";

describe("Phase 5D — Continuous Weak-Competitor Synthetic Sensitivity Experiment", () => {
  it("smoothly attenuates 15->16 boundary discontinuity without distorting rank sensitivity or monotonicity", () => {
    const report = runContinuousWeakSensitivityExperiment();

    expect(report.syntheticOnly).toBe(true);
    expect(report.retainedPrimaryCandidate).toBe("rank_aware_weak_adjusted_v1");
    expect(
      report.boundaryDiscontinuity.allCompetitorsBoundaryJump
        .continuousRampDeltaPoints,
    ).toBeLessThan(
      report.boundaryDiscontinuity.allCompetitorsBoundaryJump
        .hardThresholdDeltaPoints,
    );
    expect(
      report.boundaryDiscontinuity.singleStepIlr15To16MaxDelta.continuousRamp,
    ).toBeLessThan(
      report.boundaryDiscontinuity.singleStepIlr15To16MaxDelta.hardThreshold,
    );
    expect(report.monotonicity.hardThresholdViolations).toBe(0);
    expect(report.monotonicity.continuousRampViolations).toBe(0);
    expect(
      report.rankSensitivity.strongToRank1MinusRank9DeltaContinuousRamp,
    ).toBeGreaterThan(0);
    expect(report.explanationConsistency.partialWeakBoundaryCreditPresent).toBe(
      true,
    );
    expect(report.explanationConsistency.hardThresholdBinaryDropAt16).toBe(
      true,
    );
    expect(report.scoreCompression.hardThresholdMax).toBeLessThanOrEqual(89);
    expect(report.scoreCompression.continuousRampMax).toBeLessThanOrEqual(89);
  });

  it("grades continuous weakness smoothly across boundary values and abstains on stale synthetic inputs", () => {
    expect(
      scoreContinuousWeakness01({
        inlinkRank: 10,
        domainInlinkRank: 18,
        refDomains: 1,
      }),
    ).toBe(1);
    const partial = scoreContinuousWeakness01({
      inlinkRank: 16,
      domainInlinkRank: 26,
      refDomains: 4,
    });
    expect(partial).toBeGreaterThan(0.2);
    expect(partial).toBeLessThan(0.8);
    expect(
      scoreContinuousWeakness01({
        inlinkRank: 24,
        domainInlinkRank: 36,
        refDomains: 8,
      }),
    ).toBe(0);

    const stale = evaluateContinuousWeakRankAwareExperiment(
      buildValidSerpInput({ evaluationNowUtc: "2027-06-01T00:00:00.000Z" }),
    );
    expect(stale.abstained).toBe(true);
    expect(stale.experimentalKd).toBeNull();
  });
});
