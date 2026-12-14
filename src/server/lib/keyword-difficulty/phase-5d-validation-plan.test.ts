import { describe, expect, it } from "vitest";
import { buildStagedRealWorldValidationPlan } from "./phase-5d-validation-plan";

describe("Phase 5D — Staged Real-World Validation Plan", () => {
  it("defines Stage A (20-30 keywords) -> Stage B (300 keywords) with zero execution and Serper device caveats", () => {
    const plan = buildStagedRealWorldValidationPlan();

    expect(plan.dryRunOnly).toBe(true);
    expect(plan.executedRequests).toBe(0);
    expect(plan.creditsSpent).toBe(0);
    expect(plan.productionEngineCStatus).toBe("inactive_blocked");
    expect(plan.primaryCandidateModel).toBe("rank_aware_weak_adjusted_v1");

    expect(plan.stageA.keywordRange).toEqual({ min: 20, max: 30 });
    expect(plan.stageA.costPlan.executionAllowed).toBe(false);
    expect(plan.stageA.executionRateLimitPolicy.trialAccountRpsAllowed).toBe(1);
    expect(plan.stageA.executionRateLimitPolicy.honorRetryAfterOver60s).toBe(
      true,
    );
    expect(
      plan.stageA.serperDeviceTargetingCaveats.some((c) =>
        c.includes("device"),
      ),
    ).toBe(true);

    expect(plan.stageB.keywordRange).toEqual({ min: 300, max: 300 });
    expect(plan.stageB.costPlan.executionAllowed).toBe(false);
    expect(plan.progressionCriteriaFromAToB.length).toBeGreaterThanOrEqual(4);
  });
});
