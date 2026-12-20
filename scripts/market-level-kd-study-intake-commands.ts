/**
 * Offline Market-Level KD study CLI — intake & acquisition subcommands (1-8).
 * Live/locked acquisition gates always fail closed with zero requests.
 */
import { evaluateCandidateActivationGates } from "../src/server/lib/keyword-difficulty/market-level-activation-gates";
import { MARKET_KD_PROVIDER_SHARING_CAPABILITIES } from "../src/server/lib/keyword-difficulty/market-level-cache-policy";
import { validateFrozenEvidenceCompleteness } from "../src/server/lib/keyword-difficulty/market-level-dataset-tooling";
import { buildAcquisitionEstimates } from "./market-level-kd-study-acquisition";
import { validateAcquisitionManifestDraft } from "./market-level-kd-study-claim-checks";
import { validateCompiledDataset } from "./market-level-kd-study-dataset-helpers";
import {
  extractBaseKeywordCount,
  extractTemporalFollowUpWaves,
  extractTemporalSampleSize,
  OPTION_B_TOTAL,
} from "./market-level-kd-study-draft-helpers";
import { validateProtocolContent } from "./market-level-kd-study-protocol-validation";
import {
  computeRawSha256,
  extractArrayValue,
  flagEnabled,
  flattenPartitionCases,
  isRecordValue,
  prettyJson,
  readOptionalJson,
  readRequiredJson,
  readTextFile,
  requireStringOption,
  resultPayload,
  stringOption,
  writeTextFile,
  type StudyCommandContext,
  type StudyCommandResult,
} from "./market-level-kd-study-shared";

const PREFLIGHT_PROVIDERS = [
  "serper",
  "public_html_structure",
  "open_page_rank",
  "seranking",
];

export function validateProtocolCommand(
  context: StudyCommandContext,
): StudyCommandResult {
  const protocolPath = requireStringOption(context.options, "protocol");
  const content = readTextFile(context.io, protocolPath, "protocol file");
  const protocolSha256 = computeRawSha256(content);
  const validation = validateProtocolContent(
    content,
    protocolPath,
    protocolSha256,
  );
  return resultPayload(validation.valid ? 0 : 2, {
    command: "validate-protocol",
    ...validation,
  });
}

export function freezeProtocolCommand(
  context: StudyCommandContext,
): StudyCommandResult {
  const protocolPath = requireStringOption(context.options, "protocol");
  const content = readTextFile(context.io, protocolPath, "protocol");
  const sha256 = computeRawSha256(content);
  const expected = stringOption(context.options, "verify-sha256");
  if (expected && expected.toLowerCase() !== sha256) {
    return resultPayload(2, {
      command: "freeze-protocol",
      status: "PROTOCOL_SHA256_MISMATCH",
      protocolSha256: sha256,
    });
  }
  const validation = validateProtocolContent(content, protocolPath, sha256);
  if (!validation.valid) {
    return resultPayload(2, {
      command: "freeze-protocol",
      status: "PROTOCOL_INVALID",
      protocolSha256: sha256,
      errors: validation.errors,
    });
  }
  if (flagEnabled(context.options, "dry-run")) {
    return resultPayload(0, {
      command: "freeze-protocol",
      dryRun: true,
      protocolSha256: sha256,
      lockStatePreview: {
        protocolApprovalStatus: "draft_unapproved",
        frozenProtocolSha256: null,
        holdoutUnlockedForFinalEval: false,
      },
    });
  }
  const ownerApprovalRef = stringOption(context.options, "owner-approval-ref");
  const outPath = stringOption(context.options, "out");
  const unmetPrerequisites: string[] = [];
  if (!ownerApprovalRef) unmetPrerequisites.push("owner_approval_ref");
  if (!outPath) unmetPrerequisites.push("out_path");
  if (unmetPrerequisites.length > 0 || !ownerApprovalRef || !outPath) {
    return resultPayload(2, {
      command: "freeze-protocol",
      status: "BLOCKED_PROTOCOL_FREEZE_REQUIRES_OWNER_APPROVAL",
      protocolSha256: sha256,
      unmetPrerequisites,
    });
  }
  const frozenLock = {
    studyId: "market-level-kd-validation-v1",
    protocolSha256: sha256,
    frozenProtocolSha256: sha256,
    ownerApprovalRef,
    protocolApprovalStatus: "approved_and_frozen",
    holdoutUnlockedForFinalEval: false,
  };
  writeTextFile(context.io, outPath, prettyJson(frozenLock));
  return resultPayload(0, {
    command: "freeze-protocol",
    protocolSha256: sha256,
    outPath,
  });
}

export function validateManifestCommand(
  context: StudyCommandContext,
): StudyCommandResult {
  const input = readRequiredJson(context, "input", "acquisition manifest");
  const candidates = readOptionalJson(context, "candidates", "candidates");
  const candidateRows = candidates
    ? extractArrayValue(candidates.raw, ["candidates", "items", "cases"])
    : null;
  const result =
    isRecordValue(input.raw) && Array.isArray(input.raw.cases)
      ? validateCompiledDataset(
          input.raw.manifest ?? input.raw,
          flattenPartitionCases(input.raw) ?? [],
          candidateRows,
        )
      : validateAcquisitionManifestDraft(input.raw);
  return resultPayload(result.valid ? 0 : 2, {
    command: "validate-manifest",
    inputPath: input.filePath,
    ...result,
  });
}

function parseFollowUpWavesOption(value: string | undefined): number | null {
  if (value === undefined) return null;
  if (!/^\d+$/u.test(value)) {
    throw new Error("--follow-up-waves must be a non-negative integer");
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error("--follow-up-waves must be a non-negative integer");
  }
  return parsed;
}

export function acquisitionDryRunCommand(
  context: StudyCommandContext,
): StudyCommandResult {
  const manifest = readRequiredJson(
    context,
    "manifest",
    "acquisition manifest",
  );
  if (!isRecordValue(manifest.raw)) {
    throw new Error("acquisition manifest must be a JSON object");
  }
  const temporalOption = stringOption(context.options, "temporal-sample");
  const parsedTemporal =
    temporalOption === undefined ? null : Number.parseInt(temporalOption, 10);
  if (
    parsedTemporal !== null &&
    (!Number.isInteger(parsedTemporal) || parsedTemporal < 0)
  ) {
    throw new Error("--temporal-sample must be a non-negative integer");
  }
  const base = extractBaseKeywordCount(manifest.raw);
  const derived = extractTemporalSampleSize(manifest.raw);
  const temporalOverride =
    parsedTemporal ??
    (derived > 0 ? derived : base === OPTION_B_TOTAL ? 90 : 0);
  const followUpWaves =
    parseFollowUpWavesOption(
      stringOption(context.options, "follow-up-waves"),
    ) ?? extractTemporalFollowUpWaves(manifest.raw);
  const estimates = buildAcquisitionEstimates(
    manifest.raw,
    temporalOverride,
    followUpWaves,
  );
  return resultPayload(0, {
    command: "acquisition-dry-run",
    manifestPath: manifest.filePath,
    ...estimates,
  });
}

function providerCapability(provider: string) {
  const capability = MARKET_KD_PROVIDER_SHARING_CAPABILITIES[provider];
  return {
    provider,
    licensingStatus: capability?.licensingStatus ?? "unknown",
    writtenLicensingConfirmationReceived:
      capability?.writtenLicensingConfirmationReceived ?? false,
    crossTenantGlobalSharingAllowed:
      capability?.crossTenantGlobalSharingAllowed ?? false,
    maxStorageScope: capability?.maxStorageScope ?? "prohibited",
  };
}

export function providerPreflightCommand(
  context: StudyCommandContext,
): StudyCommandResult {
  const providers = PREFLIGHT_PROVIDERS.map(providerCapability);
  const activationGate = evaluateCandidateActivationGates({
    candidateId: "native_serp_competition_v1",
    authorityMode: "serp_only",
    evidenceProvenanceAndSufficiencyVerified: false,
    providerLicensingAndDerivedRightsVerified: false,
    independentMarketValidationPassed: false,
    externalCriterionValidityPassed: false,
    ownerActivationAndCalibrationSignoffRecorded: false,
  });
  return resultPayload(flagEnabled(context.options, "report-only") ? 0 : 2, {
    command: "provider-preflight",
    blocked: true,
    status: "BLOCKED_PENDING_WRITTEN_AUTHORIZATION",
    serperWrittenConfirmationReceived: false,
    globalSharedCachingAllowed: false,
    providers,
    activationGate,
  });
}

export function acquireSerpCommand(): StudyCommandResult {
  return resultPayload(2, {
    command: "acquire-serp",
    blocked: true,
    status: "BLOCKED_LIVE_ACQUISITION_NOT_AUTHORIZED",
    unmetPrerequisites: [
      "frozen_protocol_sha256",
      "serper_written_authorization",
      "owner_acquisition_budget_approval",
    ],
  });
}

export function extractPageEvidenceCommand(): StudyCommandResult {
  return resultPayload(2, {
    command: "extract-page-evidence",
    blocked: true,
    status: "BLOCKED_LIVE_CRAWL_NOT_AUTHORIZED",
    unmetPrerequisites: [
      "frozen_serp_snapshot",
      "public_html_collection_and_retention_clearance",
    ],
  });
}

export function validateEvidenceCommand(
  context: StudyCommandContext,
): StudyCommandResult {
  const input = readRequiredJson(context, "input", "frozen evidence");
  const records = extractArrayValue(input.raw, [
    "records",
    "evidence",
    "items",
  ]);
  if (!records) throw new Error("evidence JSON must contain a records array");
  const result = validateFrozenEvidenceCompleteness(records);
  return resultPayload(result.valid ? 0 : 2, {
    command: "validate-evidence",
    inputPath: input.filePath,
    ...result,
  });
}
