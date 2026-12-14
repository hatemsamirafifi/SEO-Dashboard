import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-query", () => ({
  useQuery: vi.fn(),
  useMutation: vi.fn(),
  useQueryClient: vi.fn(),
}));

vi.mock("@/serverFunctions/keywordDifficultySettings", () => ({
  getKeywordDifficultySettingsFn: vi.fn(),
  saveKeywordDifficultySettingsFn: vi.fn(),
}));

import { createDisabledKdSettingsContract } from "@/server/lib/keyword-difficulty/phase-5a-integration-contracts";
import { buildStagedRealWorldValidationPlan } from "@/server/lib/keyword-difficulty/phase-5d-validation-plan";
import { KeywordDifficultySettingsPanel } from "./KeywordDifficultySettingsCard";

describe("KeywordDifficultySettingsPanel", () => {
  it("renders Engine C inactive_blocked, OpenSEO retention policy, and 628 protective billing block", () => {
    const html = renderToStaticMarkup(
      <KeywordDifficultySettingsPanel
        view={{
          source: "default",
          contract: createDisabledKdSettingsContract(),
          engineCStatus: "inactive_blocked",
          activationAllowed: false,
          writtenConfirmationReceived: false,
          billingExposureSummary: {
            protectiveBlockActive: true,
            confirmedPilotSpend: 528,
            uncertainDispatchHold: 100,
            combinedConservativeExposure: 628,
            note: "SE Ranking durable protective block remains active (628 credits exposure).",
          },
          licensingState: {
            writtenConfirmationReceived: false,
            summary: "Written confirmation pending.",
            blockedGates: ["independent_derived_scoring"],
          },
          validationPlan: buildStagedRealWorldValidationPlan(),
          noteActiveProviderBudgetsUntouched: true,
        }}
        isSaving={false}
        onSave={() => {}}
      />,
    );

    expect(html).toContain("Keyword Difficulty Governance");
    expect(html).toContain("Engine C: inactive_blocked");
    expect(html).toContain("628 credits exposure");
    expect(html).toContain("OpenSEO engineering policy only");
    expect(html).toContain("Independent KD: Disabled");
    expect(html).toContain("Auto-Refresh: Disabled");
    expect(html).toContain("Explicit Paid Confirmation: Required");
    expect(html).toContain("Staged Real-World Validation Plan");
  });
});
