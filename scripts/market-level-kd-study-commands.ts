/** Offline Market-Level KD study CLI — subcommand registry and dispatcher. */
import {
  acquireSerpCommand,
  acquisitionDryRunCommand,
  extractPageEvidenceCommand,
  freezeProtocolCommand,
  providerPreflightCommand,
  validateEvidenceCommand,
  validateManifestCommand,
  validateProtocolCommand,
} from "./market-level-kd-study-intake-commands";
import {
  evaluateAgreementCommand,
  evaluateHoldoutCommand,
  finalDecisionCommand,
  fitCalibrationCommand,
  freezeModelCommand,
  generateReviewWorkbooksCommand,
  investigateDevCommand,
  unlockHoldoutCommand,
  validateAdjudicationCommand,
  validateHumanSubmissionsCommand,
} from "./market-level-kd-study-eval-commands";
import {
  DEFAULT_STUDY_IO,
  errorMessage,
  parseCommandOptions,
  resultPayload,
  type StudyCommandContext,
  type StudyCommandHandler,
  type StudyCommandIo,
  type StudyCommandResult,
} from "./market-level-kd-study-shared";

export const MARKET_LEVEL_STUDY_SUBCOMMANDS = [
  "validate-protocol",
  "freeze-protocol",
  "validate-manifest",
  "acquisition-dry-run",
  "provider-preflight",
  "acquire-serp",
  "extract-page-evidence",
  "validate-evidence",
  "generate-review-workbooks",
  "validate-human-submissions",
  "evaluate-agreement",
  "validate-adjudication",
  "investigate-dev",
  "fit-calibration",
  "freeze-model",
  "unlock-holdout",
  "evaluate-holdout",
  "final-decision",
] as const;

const HANDLERS: Readonly<Record<string, StudyCommandHandler>> = {
  "validate-protocol": validateProtocolCommand,
  "freeze-protocol": freezeProtocolCommand,
  "validate-manifest": validateManifestCommand,
  "acquisition-dry-run": acquisitionDryRunCommand,
  "provider-preflight": providerPreflightCommand,
  "acquire-serp": acquireSerpCommand,
  "extract-page-evidence": extractPageEvidenceCommand,
  "validate-evidence": validateEvidenceCommand,
  "generate-review-workbooks": generateReviewWorkbooksCommand,
  "validate-human-submissions": validateHumanSubmissionsCommand,
  "evaluate-agreement": evaluateAgreementCommand,
  "validate-adjudication": validateAdjudicationCommand,
  "investigate-dev": investigateDevCommand,
  "fit-calibration": fitCalibrationCommand,
  "freeze-model": freezeModelCommand,
  "unlock-holdout": unlockHoldoutCommand,
  "evaluate-holdout": evaluateHoldoutCommand,
  "final-decision": finalDecisionCommand,
};

const HELP_PAYLOAD = {
  usage:
    "tsx scripts/market-level-kd-study-cli.ts <subcommand> [--option value]",
  studyId: "market-level-kd-validation-v1",
  subcommands: MARKET_LEVEL_STUDY_SUBCOMMANDS,
};

export function runMarketLevelStudyCommand(
  argv: readonly string[],
  io: StudyCommandIo = DEFAULT_STUDY_IO,
): StudyCommandResult {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") {
    return resultPayload(0, { command: command ?? null, ...HELP_PAYLOAD });
  }
  const handler = HANDLERS[command];
  if (!handler) {
    return resultPayload(2, {
      command,
      error: `Unknown subcommand: ${command}`,
      subcommands: MARKET_LEVEL_STUDY_SUBCOMMANDS,
    });
  }
  const context: StudyCommandContext = {
    options: parseCommandOptions(rest),
    io,
  };
  try {
    return handler(context);
  } catch (error) {
    return resultPayload(2, { command, error: errorMessage(error) });
  }
}
