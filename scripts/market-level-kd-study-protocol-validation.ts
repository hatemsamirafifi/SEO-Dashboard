import {
  asNumber,
  findField,
  findNumber,
  findString,
  OPTION_B_PARTITIONS,
  OPTION_B_TOTAL,
  parsePartitionTargets,
} from "./market-level-kd-study-draft-helpers";
import { isRecordValue } from "./market-level-kd-study-shared";

function matchFirstNumber(text: string, patterns: readonly RegExp[]) {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function validateMarkdownProtocol(content: string) {
  const errors: string[] = [];
  if (!content.includes("market-level-kd-validation-v1")) {
    errors.push("missing studyId marker market-level-kd-validation-v1");
  }
  if (!content.includes("native_serp_competition_v1")) {
    errors.push("missing candidateVersion marker native_serp_competition_v1");
  }
  const authorityOk =
    /serp_only/i.test(content) || /opr[- ]independent/i.test(content);
  if (!authorityOk) errors.push("missing serp_only authorityMode marker");
  const development = matchFirstNumber(content, [
    /(?:development|\bdev\b)[^\n\d]{0,24}(\d+)/i,
    /(\d+)\s*(?:development|\bdev\b)/i,
  ]);
  const calibration = matchFirstNumber(content, [
    /calibration[^\n\d]{0,24}(\d+)/i,
    /(\d+)\s*calibration/i,
  ]);
  const holdout = matchFirstNumber(content, [
    /holdout[^\n\d]{0,24}(\d+)/i,
    /(\d+)\s*holdout/i,
  ]);
  let targets: { development: number; calibration: number; holdout: number };
  const found = [development, calibration, holdout].filter(
    (value) => value !== null,
  ).length;
  if (found === 0) {
    targets = { ...OPTION_B_PARTITIONS };
  } else if (development === null || calibration === null || holdout === null) {
    errors.push("incomplete partition count markers");
    targets = { ...OPTION_B_PARTITIONS };
  } else {
    targets = { development, calibration, holdout };
  }
  const total =
    matchFirstNumber(content, [
      /\bN\s*=\s*(\d+)/i,
      /totalKeywords\s*[:=]\s*(\d+)/i,
      /total\s+(?:sample|keywords?)[^\n\d]{0,20}(\d+)/i,
    ]) ?? OPTION_B_TOTAL;
  if (targets.development + targets.calibration + targets.holdout !== total) {
    errors.push(
      `partition counts ${targets.development}+${targets.calibration}+${targets.holdout} do not equal totalKeywords ${total}`,
    );
  }
  const reviewerCount =
    matchFirstNumber(content, [
      /reviewerCount\s*[:=]\s*(\d+)/i,
      /(\d+)\s+(?:blinded\s+)?reviewers?\b/i,
    ]) ?? (/3[- ]reviewer/i.test(content) ? 3 : null);
  if (reviewerCount !== 3) errors.push("reviewerCount must be 3");
  const adjudicatorCount =
    matchFirstNumber(content, [
      /adjudicatorCount\s*[:=]\s*(\d+)/i,
      /(\d+)\s+adjudicators?\b/i,
    ]) ?? (/adjudicator/i.test(content) ? 1 : null);
  if (adjudicatorCount !== 1) errors.push("adjudicatorCount must be 1");
  const engineCPinned =
    /inactive_blocked/.test(content) &&
    !/activationAllowed\s*[:=]\s*true/i.test(content);
  if (!engineCPinned) errors.push("Engine C must be pinned inactive_blocked");
  return {
    errors,
    studyId: content.includes("market-level-kd-validation-v1")
      ? "market-level-kd-validation-v1"
      : null,
    candidateVersion: content.includes("native_serp_competition_v1")
      ? "native_serp_competition_v1"
      : null,
    authorityMode: authorityOk ? "serp_only" : null,
    partitionTargets: targets,
    totalKeywords: total,
    reviewerCount,
    adjudicatorCount,
    engineCPinned,
  };
}

export function validateProtocolContent(
  content: string,
  filePath: string,
  sha256: string,
) {
  const trimmed = content.trimStart();
  const isMarkdown = filePath.endsWith(".md") || !trimmed.startsWith("{");
  if (isMarkdown) {
    const markdown = validateMarkdownProtocol(content);
    return {
      valid: markdown.errors.length === 0,
      format: "markdown" as const,
      protocolSha256: sha256,
      ...markdown,
      errors: markdown.errors,
    };
  }
  try {
    return validateStructuredProtocol(content, sha256);
  } catch (error) {
    return {
      valid: false,
      format: "json" as const,
      errors: [
        `Invalid protocol JSON: ${error instanceof Error ? error.message : String(error)}`,
      ],
      protocolSha256: sha256,
      studyId: null,
      candidateVersion: null,
      authorityMode: null,
      partitionTargets: { ...OPTION_B_PARTITIONS },
      totalKeywords: OPTION_B_TOTAL,
      reviewerCount: null,
      adjudicatorCount: null,
      engineCPinned: false,
    };
  }
}

function validateStructuredProtocol(content: string, sha256: string) {
  const parsed: unknown = JSON.parse(content);
  if (!isRecordValue(parsed))
    throw new Error("protocol JSON must be an object");
  const root = parsed;
  const errors: string[] = [];
  const studyId = findString(root, ["studyId"]);
  const candidateVersion = findString(root, [
    "candidateVersion",
    "candidateId",
    "candidate",
  ]);
  const authorityMode = findString(root, ["authorityMode"]);
  if (studyId !== "market-level-kd-validation-v1") {
    errors.push("studyId must equal market-level-kd-validation-v1");
  }
  if (candidateVersion !== "native_serp_competition_v1") {
    errors.push("candidateVersion must equal native_serp_competition_v1");
  }
  if (authorityMode !== "serp_only") {
    errors.push("authorityMode must equal serp_only");
  }
  const rawTargets = parsePartitionTargets(root);
  const partitionTargets =
    rawTargets.development === null &&
    rawTargets.calibration === null &&
    rawTargets.holdout === null
      ? { ...OPTION_B_PARTITIONS }
      : {
          development: rawTargets.development,
          calibration: rawTargets.calibration,
          holdout: rawTargets.holdout,
        };
  const totalKeywords =
    findNumber(root, [
      "totalKeywords",
      "totalSample",
      "totalSampleSize",
      "sampleSize",
      "totalN",
      "n",
    ]) ?? OPTION_B_TOTAL;
  if (
    partitionTargets.development === null ||
    partitionTargets.calibration === null ||
    partitionTargets.holdout === null ||
    !Number.isInteger(partitionTargets.development) ||
    !Number.isInteger(partitionTargets.calibration) ||
    !Number.isInteger(partitionTargets.holdout) ||
    partitionTargets.development < 0 ||
    partitionTargets.calibration < 0 ||
    partitionTargets.holdout < 0
  ) {
    errors.push("partition counts must be non-negative integers");
  } else if (
    partitionTargets.development +
      partitionTargets.calibration +
      partitionTargets.holdout !==
    totalKeywords
  ) {
    errors.push(
      `partition counts ${partitionTargets.development}+${partitionTargets.calibration}+${partitionTargets.holdout} do not equal totalKeywords ${totalKeywords}`,
    );
  }
  const reviewerRaw = findField(root, ["reviewerCount", "reviewers"]);
  const reviewerCount = Array.isArray(reviewerRaw)
    ? reviewerRaw.length
    : asNumber(reviewerRaw);
  if (reviewerCount !== 3) errors.push("reviewerCount must be 3");
  const adjudicatorRaw = findField(root, ["adjudicatorCount", "adjudicators"]);
  const adjudicatorCount = Array.isArray(adjudicatorRaw)
    ? adjudicatorRaw.length
    : asNumber(adjudicatorRaw);
  if (adjudicatorCount !== 1) errors.push("adjudicatorCount must be 1");
  const engineCRaw = findField(root, ["engineCState", "engineCPin", "engineC"]);
  const engineCStatus =
    isRecordValue(engineCRaw) && typeof engineCRaw.status === "string"
      ? engineCRaw.status
      : findString(root, ["engineCStatus"]);
  const activationAllowed = isRecordValue(engineCRaw)
    ? engineCRaw.activationAllowed
    : undefined;
  const engineCPinned = !isRecordValue(engineCRaw)
    ? false
    : engineCStatus === "inactive_blocked" && activationAllowed !== true;
  if (!engineCPinned) errors.push("Engine C must be pinned inactive_blocked");
  return {
    valid: errors.length === 0,
    format: "json" as const,
    errors,
    protocolSha256: sha256,
    studyId,
    candidateVersion,
    authorityMode,
    partitionTargets,
    totalKeywords,
    reviewerCount,
    adjudicatorCount,
    engineCPinned,
  };
}
