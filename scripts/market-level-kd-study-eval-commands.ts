/**
 * Offline Market-Level KD study CLI — calibration & final decision subcommands
 * (13-18), plus the blinded human review handlers (9-12) re-exported from
 * `market-level-kd-study-review-commands`. Engine C stays inactive_blocked.
 */
import {
  HoldoutContaminationError,
  evaluateLockedHoldoutPartition,
  runCalibrationDiagnostics,
  runDevelopmentInvestigation,
  type MarketEvaluationRow,
} from "../src/server/lib/keyword-difficulty/market-level-calibration-tooling";
import {
  computeRawSha256,
  errorMessage,
  extractArrayValue,
  flagEnabled,
  isRecordValue,
  normalizeProtocolLockState,
  prettyJson,
  readOptionalJson,
  readRequiredJson,
  resultPayload,
  stringOption,
  writeTextFile,
  type StudyCommandContext,
  type StudyCommandResult,
  type StudyProtocolLockState,
} from "./market-level-kd-study-shared";
export {
  evaluateAgreementCommand,
  generateReviewWorkbooksCommand,
  validateAdjudicationCommand,
  validateHumanSubmissionsCommand,
} from "./market-level-kd-study-review-commands";

const MISSING_EXTERNAL =
  "external_criterion_validity_missing_human_agreement_alone_insufficient";

function ok(
  command: string,
  payload: Record<string, unknown>,
): StudyCommandResult {
  return resultPayload(0, { command, ...payload });
}

function blocked(
  command: string,
  status: string,
  unmetPrerequisites: readonly string[],
  payload: Record<string, unknown> = {},
): StudyCommandResult {
  return resultPayload(2, {
    command,
    blocked: true,
    status,
    unmetPrerequisites,
    ...payload,
  });
}

function pushIf(list: string[], condition: boolean, item: string): void {
  if (condition) list.push(item);
}

function lockApproved(state: StudyProtocolLockState): boolean {
  return (
    state.protocolApprovalStatus === "approved_and_frozen" &&
    Boolean(state.frozenProtocolSha256)
  );
}

function readRows(context: StudyCommandContext, label: string) {
  const input = readRequiredJson(context, "input", label);
  const rows = extractArrayValue(input.raw, ["rows", "cases"]);
  if (!rows) throw new Error("--input must contain a rows array");
  return rows;
}

function guarded(
  command: string,
  statuses: readonly [string, string],
  run: () => Record<string, unknown>,
): StudyCommandResult {
  try {
    return ok(command, run());
  } catch (error) {
    return resultPayload(2, {
      command,
      blocked: true,
      status:
        error instanceof HoldoutContaminationError ? statuses[0] : statuses[1],
      error: errorMessage(error),
    });
  }
}

export const investigateDevCommand = (
  context: StudyCommandContext,
): StudyCommandResult =>
  ok(
    "investigate-dev",
    runDevelopmentInvestigation(
      readRows(context, "development rows") as MarketEvaluationRow[],
    ),
  );

export const fitCalibrationCommand = (
  context: StudyCommandContext,
): StudyCommandResult => {
  const lockState = normalizeProtocolLockState(
    readRequiredJson(context, "lock", "protocol lock").raw,
  );
  return guarded(
    "fit-calibration",
    [
      "BLOCKED_CALIBRATION_HOLDOUT_CONTAMINATION",
      "BLOCKED_CALIBRATION_INVALID",
    ],
    () =>
      runCalibrationDiagnostics(
        readRows(context, "calibration rows") as MarketEvaluationRow[],
        lockState,
        {
          syntheticDryRunOnly: flagEnabled(
            context.options,
            "synthetic-dry-run",
          ),
        },
      ),
  );
};

export const freezeModelCommand = (
  context: StudyCommandContext,
): StudyCommandResult => {
  const calibration = readRequiredJson(context, "calibration", "calibration");
  const lockState = normalizeProtocolLockState(
    readRequiredJson(context, "lock", "protocol lock").raw,
  );
  const ownerApprovalRef = stringOption(context.options, "owner-approval-ref");
  const modelSha256 = stringOption(context.options, "model-sha256");
  const unmet: string[] = [];
  pushIf(unmet, !lockApproved(lockState), "approved_frozen_protocol_lock");
  pushIf(
    unmet,
    !isRecordValue(calibration.raw) ||
      calibration.raw.validForProductionCalibration !== true,
    "valid_production_calibration",
  );
  pushIf(unmet, !ownerApprovalRef, "owner_approval_ref");
  pushIf(unmet, !modelSha256, "model_sha256");
  if (unmet.length > 0 || !ownerApprovalRef || !modelSha256) {
    return blocked(
      "freeze-model",
      "BLOCKED_MODEL_FREEZE_PREREQUISITES_UNMET",
      unmet,
      { modelFrozen: false },
    );
  }
  const outPath = stringOption(context.options, "out");
  const freeze = {
    modelFrozen: true,
    modelSha256,
    ownerApprovalRef,
    frozenProtocolSha256: lockState.frozenProtocolSha256,
    weightsMutated: false,
  };
  if (outPath) writeTextFile(context.io, outPath, prettyJson(freeze));
  return ok("freeze-model", { ...freeze, outPath: outPath ?? null });
};

export const unlockHoldoutCommand = (
  context: StudyCommandContext,
): StudyCommandResult => {
  const lockRaw = readRequiredJson(context, "lock", "protocol lock").raw;
  const lockState = normalizeProtocolLockState(lockRaw);
  const reliability = readOptionalJson(context, "reliability", "reliability");
  const thresholds = isRecordValue(reliability?.raw)
    ? reliability.raw.meetsProtocolThresholds
    : undefined;
  const modelFreeze = readOptionalJson(
    context,
    "model-freeze",
    "freeze record",
  );
  const ownerUnlockRef = stringOption(context.options, "owner-unlock-ref");
  const reliabilityPassed =
    isRecordValue(thresholds) &&
    thresholds.alphaPassed === true &&
    thresholds.meanWeightedKappaPassed === true &&
    thresholds.abstentionRatePassed === true;
  const unmet: string[] = [];
  pushIf(unmet, !lockApproved(lockState), "approved_frozen_protocol_lock");
  pushIf(unmet, !reliabilityPassed, "reliability_protocol_thresholds");
  pushIf(
    unmet,
    !isRecordValue(modelFreeze?.raw) || modelFreeze.raw.modelFrozen !== true,
    "model_freeze_record",
  );
  pushIf(unmet, !ownerUnlockRef, "owner_unlock_ref");
  if (unmet.length > 0 || !ownerUnlockRef) {
    return blocked("unlock-holdout", "BLOCKED_HOLDOUT_REMAINS_LOCKED", unmet, {
      holdoutUnlockedForFinalEval: false,
    });
  }
  const outPath = stringOption(context.options, "out");
  if (outPath) {
    const raw = isRecordValue(lockRaw) ? lockRaw : {};
    writeTextFile(
      context.io,
      outPath,
      prettyJson({
        ...raw,
        protocolApprovalStatus: "approved_and_frozen",
        frozenProtocolSha256: lockState.frozenProtocolSha256,
        holdoutUnlockedForFinalEval: true,
        ownerUnlockRef,
      }),
    );
  }
  return ok("unlock-holdout", {
    holdoutUnlockedForFinalEval: true,
    ownerUnlockRef,
    outPath: outPath ?? null,
  });
};

export const evaluateHoldoutCommand = (
  context: StudyCommandContext,
): StudyCommandResult => {
  const lockState = normalizeProtocolLockState(
    readRequiredJson(context, "lock", "protocol lock").raw,
  );
  return guarded(
    "evaluate-holdout",
    ["BLOCKED_HOLDOUT_CONTAMINATION_OR_LOCKED", "BLOCKED_HOLDOUT_INVALID"],
    () =>
      evaluateLockedHoldoutPartition(
        readRows(context, "holdout rows") as MarketEvaluationRow[],
        lockState,
        {
          syntheticDryRunOnly: flagEnabled(
            context.options,
            "synthetic-dry-run",
          ),
        },
      ),
  );
};

export const finalDecisionCommand = (
  context: StudyCommandContext,
): StudyCommandResult => {
  const raw = readRequiredJson(context, "holdout-report", "holdout report").raw;
  const external = readOptionalJson(
    context,
    "external-validity",
    "external criterion validity",
  )?.raw;
  const externalPassed =
    isRecordValue(external) &&
    external.externalCriterionValidityPassed === true;
  const metrics =
    isRecordValue(raw) && isRecordValue(raw.rankMetrics)
      ? raw.rankMetrics
      : isRecordValue(raw)
        ? raw
        : {};
  return ok("final-decision", {
    separateOwnerActivationApprovalRequired: true,
    externalCriterionValidityPassed: externalPassed,
    blockers: externalPassed ? [] : [MISSING_EXTERNAL],
    humanAgreementAloneInsufficient: true,
    holdoutSummary: {
      spearmanRho:
        typeof metrics.spearmanRho === "number" ? metrics.spearmanRho : null,
      exceedsBothBaselines: metrics.exceedsBothBaselines === true,
      reportSha256:
        isRecordValue(raw) && typeof raw.reportSha256 === "string"
          ? raw.reportSha256
          : computeRawSha256(prettyJson(raw)),
    },
    activationAllowed: false,
  });
};
