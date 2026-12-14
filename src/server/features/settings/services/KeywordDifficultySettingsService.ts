import { z } from "zod";
import { SeoProviderSettingsRepository } from "@/server/features/settings/repositories/SeoProviderSettingsRepository";
import {
  NATIVE_KD_RETENTION_POLICIES,
  type NativeKdRetentionPolicyId,
} from "@/server/lib/keyword-difficulty/native-kd-governance";
import { NATIVE_KD_LICENSING_DECISION } from "@/server/lib/keyword-difficulty/native-kd-v2-models";
import type { NativeKdValidationStatus } from "@/server/lib/keyword-difficulty/native-kd-validation-cohort";
import {
  createDisabledKdSettingsContract,
  type DisabledKdSettingsContract,
} from "@/server/lib/keyword-difficulty/phase-5a-integration-contracts";
import { buildPhase5cLicensingAuthorizationState } from "@/server/lib/keyword-difficulty/phase-5c-readiness-contracts";
import {
  buildStagedRealWorldValidationPlan,
  type StagedRealWorldValidationPlan,
} from "@/server/lib/keyword-difficulty/phase-5d-validation-plan";

const KD_SETTINGS_PROVIDER = "keyword_difficulty";

export const NATIVE_KD_MODES = [
  "disabled",
  "experimental_serp_only",
  "experimental_opr_enhanced",
  "validated",
] as const;

export type NativeKdMode = (typeof NATIVE_KD_MODES)[number];

export const NATIVE_KD_CANDIDATE_VERSIONS = [
  "native_serp_competition_v2",
  "native_serp_competition_v1",
  "native_opr_enhanced_v2",
] as const;

export type NativeKdCandidateVersion =
  (typeof NATIVE_KD_CANDIDATE_VERSIONS)[number];

export const nativeKdGovernancePatchSchema = z.object({
  mode: z.enum(NATIVE_KD_MODES).optional(),
  candidateVersion: z.enum(NATIVE_KD_CANDIDATE_VERSIONS).optional(),
  manualCalculationEnabled: z.boolean().optional(),
  maxKeywordsPerOperation: z.number().int().min(1).max(50).optional(),
  serperMonthlyBudget: z.number().int().min(0).max(5000).optional(),
  oprMonthlyDomainBudget: z.number().int().min(0).max(30_000).optional(),
  maxCrawlerUrlsPerOperation: z.number().int().min(5).max(100).optional(),
  maxCrawlerRequestsPerOperation: z.number().int().min(10).max(300).optional(),
  retentionPolicyId: z.enum(NATIVE_KD_RETENTION_POLICIES).optional(),
  evidenceFreshnessHours: z.number().int().min(1).max(720).optional(),
  allowManualRefresh: z.boolean().optional(),
});

export type NativeKdGovernanceConfig = {
  mode: NativeKdMode;
  candidateVersion: NativeKdCandidateVersion;
  manualCalculationEnabled: boolean;
  automaticCalculationsEnabled: false;
  maxKeywordsPerOperation: number;
  serperMonthlyBudget: number;
  oprMonthlyDomainBudget: number;
  maxCrawlerUrlsPerOperation: number;
  maxCrawlerRequestsPerOperation: number;
  retentionPolicyId: NativeKdRetentionPolicyId;
  evidenceFreshnessHours: number;
  allowManualRefresh: boolean;
  externalAiTransmissionPolicy: "deny_all_restricted";
  licensingStatus: {
    serper: typeof NATIVE_KD_LICENSING_DECISION.serper.status;
    openPageRank: typeof NATIVE_KD_LICENSING_DECISION.openPageRank.status;
    oprDerivedScoringAllowed: boolean;
  };
  validationStatuses: {
    stageAHumanReview: NativeKdValidationStatus;
    independentCohort: NativeKdValidationStatus;
    longitudinal: NativeKdValidationStatus;
  };
};

const persistedKdPatchSchema = z.object({
  preferredKdSource: z
    .enum(["direct_provider", "cache_only_competition"])
    .optional(),
  retentionTier: z.enum(["24h", "7d", "30d"]).optional(),
  monthlyCreditBudget: z.number().int().min(0).max(100_000).optional(),
  maxUrlsPerOperation: z.number().int().min(1).max(100).optional(),
  maxKeywordsPerOperation: z.number().int().min(1).max(500).optional(),
  nativeKd: nativeKdGovernancePatchSchema.optional(),
});

export type SaveKeywordDifficultySettingsPatch = z.infer<
  typeof persistedKdPatchSchema
>;

export type KeywordDifficultySettingsView = {
  source: "project" | "organization" | "default";
  contract: DisabledKdSettingsContract;
  engineCStatus: "inactive_blocked";
  activationAllowed: false;
  writtenConfirmationReceived: false;
  billingExposureSummary: {
    protectiveBlockActive: true;
    confirmedPilotSpend: number;
    uncertainDispatchHold: number;
    combinedConservativeExposure: number;
    note: string;
  };
  licensingState: {
    writtenConfirmationReceived: false;
    summary: string;
    blockedGates: string[];
  };
  validationPlan: StagedRealWorldValidationPlan;
  noteActiveProviderBudgetsUntouched: true;
  nativeKd?: NativeKdGovernanceConfig;
};

export function createDefaultNativeKdConfig(): NativeKdGovernanceConfig {
  return {
    mode: "disabled",
    candidateVersion: "native_serp_competition_v2",
    manualCalculationEnabled: false,
    automaticCalculationsEnabled: false,
    maxKeywordsPerOperation: 10,
    serperMonthlyBudget: 500,
    oprMonthlyDomainBudget: 30_000,
    maxCrawlerUrlsPerOperation: 60,
    maxCrawlerRequestsPerOperation: 180,
    retentionPolicyId: "bounded_local_7d",
    evidenceFreshnessHours: 168,
    allowManualRefresh: true,
    externalAiTransmissionPolicy: "deny_all_restricted",
    licensingStatus: {
      serper: NATIVE_KD_LICENSING_DECISION.serper.status,
      openPageRank: NATIVE_KD_LICENSING_DECISION.openPageRank.status,
      oprDerivedScoringAllowed:
        NATIVE_KD_LICENSING_DECISION.openPageRank.oprDerivedScoringAllowed,
    },
    validationStatuses: {
      stageAHumanReview: "validation_pending_human_review",
      independentCohort: "validation_pending_independent_cohort",
      longitudinal: "validation_pending_longitudinal",
    },
  };
}

function parseStoredOverrides(
  raw: string | null | undefined,
): SaveKeywordDifficultySettingsPatch | undefined {
  if (!raw) return undefined;
  try {
    const parsed = persistedKdPatchSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function resolveNativeKdConfig(
  patch: z.infer<typeof nativeKdGovernancePatchSchema> | undefined,
): NativeKdGovernanceConfig {
  const defaults = createDefaultNativeKdConfig();
  const mode =
    patch?.mode === "experimental_serp_only"
      ? "experimental_serp_only"
      : "disabled";
  const candidateVersion =
    patch?.candidateVersion === "native_serp_competition_v1"
      ? "native_serp_competition_v1"
      : defaults.candidateVersion;
  return {
    ...defaults,
    mode,
    candidateVersion,
    manualCalculationEnabled:
      mode === "experimental_serp_only"
        ? (patch?.manualCalculationEnabled ?? true)
        : false,
    maxKeywordsPerOperation:
      patch?.maxKeywordsPerOperation ?? defaults.maxKeywordsPerOperation,
    serperMonthlyBudget:
      patch?.serperMonthlyBudget ?? defaults.serperMonthlyBudget,
    oprMonthlyDomainBudget:
      patch?.oprMonthlyDomainBudget ?? defaults.oprMonthlyDomainBudget,
    maxCrawlerUrlsPerOperation:
      patch?.maxCrawlerUrlsPerOperation ?? defaults.maxCrawlerUrlsPerOperation,
    maxCrawlerRequestsPerOperation:
      patch?.maxCrawlerRequestsPerOperation ??
      defaults.maxCrawlerRequestsPerOperation,
    retentionPolicyId: patch?.retentionPolicyId ?? defaults.retentionPolicyId,
    evidenceFreshnessHours:
      patch?.evidenceFreshnessHours ?? defaults.evidenceFreshnessHours,
    allowManualRefresh:
      patch?.allowManualRefresh ?? defaults.allowManualRefresh,
  };
}

function buildView(
  source: "project" | "organization" | "default",
  overrides?: SaveKeywordDifficultySettingsPatch,
): KeywordDifficultySettingsView {
  const contract = createDisabledKdSettingsContract(overrides);
  const licensing = buildPhase5cLicensingAuthorizationState({
    deploymentMode: "private_local_internal",
    isTrial: true,
  });
  const blockedGates = licensing.gates
    .filter(
      (g) => g.status !== "conditionally_permitted_subject_to_tos_and_policy",
    )
    .map((g) => g.gate);

  return {
    source,
    contract,
    engineCStatus: "inactive_blocked",
    activationAllowed: false,
    writtenConfirmationReceived: false,
    billingExposureSummary: {
      protectiveBlockActive: true,
      confirmedPilotSpend: 528,
      uncertainDispatchHold: 100,
      combinedConservativeExposure: 628,
      note: "SE Ranking durable protective block remains active (528 committed + 100 uncertain hold on dres_850dongy75tmxd84ueg = 628 credits exposure). Settings cannot bypass billing protection.",
    },
    licensingState: {
      writtenConfirmationReceived: false,
      summary:
        "SE Ranking Section 8.2 permits internal analytics & bounded internal caching under OpenSEO policy, while independent derived scoring & Mangools calibration remain blocked pending written confirmation.",
      blockedGates,
    },
    validationPlan: buildStagedRealWorldValidationPlan({
      protectiveBillingBlockActive: true,
      licensingWrittenConfirmationReceived: false,
    }),
    noteActiveProviderBudgetsUntouched: true,
    nativeKd: resolveNativeKdConfig(overrides?.nativeKd),
  };
}

export async function getKeywordDifficultySettingsView(input: {
  organizationId: string;
  projectId?: string;
}): Promise<KeywordDifficultySettingsView> {
  if (input.projectId) {
    const projRow =
      await SeoProviderSettingsRepository.getProjectProviderSettingsRow(
        input.projectId,
        KD_SETTINGS_PROVIDER,
      );
    if (projRow) {
      return buildView(
        "project",
        parseStoredOverrides(projRow.credentialsCiphertext),
      );
    }
  }

  const orgRow =
    await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
      input.organizationId,
      KD_SETTINGS_PROVIDER,
    );
  if (orgRow) {
    return buildView(
      "organization",
      parseStoredOverrides(orgRow.credentialsCiphertext),
    );
  }

  return buildView("default");
}

export async function saveKeywordDifficultySettings(input: {
  organizationId: string;
  projectId?: string;
  patch: SaveKeywordDifficultySettingsPatch;
}): Promise<KeywordDifficultySettingsView> {
  const safePatch = persistedKdPatchSchema.parse(input.patch);
  if (safePatch.nativeKd?.mode === "experimental_opr_enhanced") {
    throw new Error(
      "OPR-enhanced Native KD scoring remains gated (`licensing_unresolved_derived_scoring_gated`) pending written Keywords Everywhere authorization.",
    );
  }
  if (safePatch.nativeKd?.mode === "validated") {
    throw new Error(
      "Validated Engine C mode cannot be enabled: Engine C stays `inactive_blocked` until human review, independent 60-keyword cohort, and longitudinal gates pass.",
    );
  }

  const current = await getKeywordDifficultySettingsView({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  const curNative = current.nativeKd ?? createDefaultNativeKdConfig();
  const nextMode = safePatch.nativeKd?.mode ?? curNative.mode;

  const merged: SaveKeywordDifficultySettingsPatch = {
    preferredKdSource:
      safePatch.preferredKdSource ?? current.contract.preferredKdSource,
    retentionTier:
      safePatch.retentionTier ?? current.contract.retentionPolicy.tier,
    monthlyCreditBudget:
      safePatch.monthlyCreditBudget ?? current.contract.monthlyCreditBudget,
    maxUrlsPerOperation:
      safePatch.maxUrlsPerOperation ?? current.contract.maxUrlsPerOperation,
    maxKeywordsPerOperation:
      safePatch.maxKeywordsPerOperation ??
      current.contract.maxKeywordsPerOperation,
    nativeKd: {
      mode: nextMode,
      candidateVersion:
        safePatch.nativeKd?.candidateVersion ?? curNative.candidateVersion,
      manualCalculationEnabled:
        nextMode === "experimental_serp_only"
          ? (safePatch.nativeKd?.manualCalculationEnabled ??
            (safePatch.nativeKd?.mode
              ? true
              : curNative.manualCalculationEnabled))
          : false,
      maxKeywordsPerOperation:
        safePatch.nativeKd?.maxKeywordsPerOperation ??
        curNative.maxKeywordsPerOperation,
      serperMonthlyBudget:
        safePatch.nativeKd?.serperMonthlyBudget ??
        curNative.serperMonthlyBudget,
      oprMonthlyDomainBudget:
        safePatch.nativeKd?.oprMonthlyDomainBudget ??
        curNative.oprMonthlyDomainBudget,
      maxCrawlerUrlsPerOperation:
        safePatch.nativeKd?.maxCrawlerUrlsPerOperation ??
        curNative.maxCrawlerUrlsPerOperation,
      maxCrawlerRequestsPerOperation:
        safePatch.nativeKd?.maxCrawlerRequestsPerOperation ??
        curNative.maxCrawlerRequestsPerOperation,
      retentionPolicyId:
        safePatch.nativeKd?.retentionPolicyId ?? curNative.retentionPolicyId,
      evidenceFreshnessHours:
        safePatch.nativeKd?.evidenceFreshnessHours ??
        curNative.evidenceFreshnessHours,
      allowManualRefresh:
        safePatch.nativeKd?.allowManualRefresh ?? curNative.allowManualRefresh,
    },
  };

  createDisabledKdSettingsContract(merged);

  const payloadJson = JSON.stringify(merged);
  if (input.projectId) {
    await SeoProviderSettingsRepository.upsertProjectProviderSettingsRow(
      input.projectId,
      KD_SETTINGS_PROVIDER,
      {
        enabled: true,
        circuitBreakerEnabled: true,
        maxRetries: 0,
        credentialsCiphertext: payloadJson,
      },
    );
  } else {
    await SeoProviderSettingsRepository.upsertOrganizationProviderSettingsRow(
      input.organizationId,
      KD_SETTINGS_PROVIDER,
      {
        enabled: true,
        circuitBreakerEnabled: true,
        maxRetries: 0,
        credentialsCiphertext: payloadJson,
      },
    );
  }

  return getKeywordDifficultySettingsView({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
}
