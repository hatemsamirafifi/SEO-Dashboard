/**
 * Offline Market-Level KD study CLI — blinded human review subcommands (9-12).
 * Deterministic and offline: no live HTTP/AI/D1 client, no fabricated ratings.
 */
import path from "node:path";
import {
  analyzeMarketReviewerDisagreement,
  assertBlindedWorkbookClean,
  marketReviewAdjudicationSchema,
  packageBlindedMarketReviewWorkbooks,
  validateMarketHumanSubmission,
  type MarketHumanReviewSubmission,
  type MarketReviewCaseInput,
} from "../src/server/lib/keyword-difficulty/market-level-human-review-tooling";
import {
  computeRawSha256,
  extractArrayValue,
  flagEnabled,
  formatZodIssues,
  isRecordValue,
  prettyJson,
  readOptionalJson,
  readRequiredJson,
  requireStringOption,
  resultPayload,
  stringOption,
  writeTextFile,
  type StudyCommandContext,
  type StudyCommandResult,
} from "./market-level-kd-study-shared";

const WORKBOOK_FILES = [
  "reviewer-1.json",
  "reviewer-2.json",
  "reviewer-3.json",
  "sealed-key.json",
];
const FORBIDDEN_KEYS = new Set([
  "experimentalScore",
  "score",
  "numericKd",
  "oprScore",
  "mangoolsKd",
  "serankingKd",
]);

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

function findLeakageKeys(
  node: unknown,
  location: string,
  found: string[],
): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) =>
      findLeakageKeys(item, `${location}[${index}]`, found),
    );
    return;
  }
  if (!isRecordValue(node)) return;
  for (const [key, child] of Object.entries(node)) {
    const childPath = location ? `${location}.${key}` : key;
    if (FORBIDDEN_KEYS.has(key)) found.push(childPath);
    findLeakageKeys(child, childPath, found);
  }
}

function parseReviewPlan(options: Record<string, string>) {
  const seed = Number(requireStringOption(options, "seed"));
  if (!Number.isInteger(seed) || !Number.isFinite(seed)) {
    throw new Error("--seed must be a finite integer");
  }
  const ids = requireStringOption(options, "reviewers")
    .split(",")
    .map((id) => id.trim());
  if (ids.length !== 3 || ids.some((id) => id.length === 0)) {
    throw new Error("--reviewers requires exactly 3 comma-separated ids");
  }
  return { seed, reviewerIds: ids as [string, string, string] };
}

export const generateReviewWorkbooksCommand = (
  context: StudyCommandContext,
): StudyCommandResult => {
  const input = readRequiredJson(context, "input", "review cases");
  const cases = extractArrayValue(input.raw, ["cases", "items"]);
  if (!cases) throw new Error("--input must contain a cases array");
  const packaged = packageBlindedMarketReviewWorkbooks(
    cases as MarketReviewCaseInput[],
    parseReviewPlan(context.options),
  );
  packaged.workbooks.forEach(assertBlindedWorkbookClean);
  const workbooks = packaged.workbooks.map((workbook) => ({
    reviewerId: workbook.reviewerId,
    workbookSha256: workbook.workbookSha256,
  }));
  const sealedKeySha256 = computeRawSha256(prettyJson(packaged.sealedKey));
  if (flagEnabled(context.options, "dry-run")) {
    return ok("generate-review-workbooks", {
      dryRun: true,
      reviewerCount: 3,
      workbooks,
      sealedKeySha256,
    });
  }
  const outDir = stringOption(context.options, "out-dir");
  if (!outDir) {
    return blocked(
      "generate-review-workbooks",
      "BLOCKED_REVIEW_WORKBOOK_OUT_DIR_REQUIRED",
      ["out_dir"],
    );
  }
  const targets = WORKBOOK_FILES.map((name) => path.join(outDir, name));
  const existingFiles = targets.filter((target) =>
    context.io.existsSync(target),
  );
  if (existingFiles.length > 0) {
    return blocked(
      "generate-review-workbooks",
      "BLOCKED_REVIEW_WORKBOOK_OUTPUT_EXISTS",
      [],
      { existingFiles },
    );
  }
  [...packaged.workbooks, packaged.sealedKey].forEach((value, index) =>
    writeTextFile(context.io, targets[index], prettyJson(value)),
  );
  return ok("generate-review-workbooks", {
    dryRun: false,
    workbooks,
    writtenFiles: targets,
  });
};

export const validateHumanSubmissionsCommand = (
  context: StudyCommandContext,
): StudyCommandResult => {
  const workbook = readRequiredJson(context, "workbook", "workbook").raw;
  const submission = readRequiredJson(context, "submission", "submission").raw;
  if (
    !isRecordValue(workbook) ||
    !Array.isArray(workbook.cases) ||
    typeof workbook.reviewerId !== "string" ||
    typeof workbook.workbookSha256 !== "string"
  ) {
    throw new Error("workbook JSON requires reviewerId, workbookSha256, cases");
  }
  const anonymousCaseIds = workbook.cases.map((item) =>
    isRecordValue(item) && typeof item.anonymousCaseId === "string"
      ? item.anonymousCaseId
      : "",
  );
  const result = validateMarketHumanSubmission(submission, {
    reviewerId: workbook.reviewerId,
    workbookSha256: workbook.workbookSha256,
    anonymousCaseIds,
  });
  return resultPayload(result.valid ? 0 : 2, {
    command: "validate-human-submissions",
    valid: result.valid,
    errors: result.errors,
  });
};

export const evaluateAgreementCommand = (
  context: StudyCommandContext,
): StudyCommandResult => {
  const file = readRequiredJson(context, "submissions", "submissions");
  const submissions = extractArrayValue(file.raw, ["submissions", "items"]);
  if (!submissions) {
    throw new Error("--submissions must contain a submissions array");
  }
  const adjudication = readOptionalJson(
    context,
    "adjudication",
    "adjudication",
  );
  const report = analyzeMarketReviewerDisagreement(
    submissions as MarketHumanReviewSubmission[],
    adjudication?.raw,
  );
  return ok("evaluate-agreement", {
    ...report,
    humanAgreementProvesEmpiricalRanking: false,
  });
};

export const validateAdjudicationCommand = (
  context: StudyCommandContext,
): StudyCommandResult => {
  const input = readRequiredJson(context, "input", "adjudication");
  const leakageKeys: string[] = [];
  findLeakageKeys(input.raw, "", leakageKeys);
  const parsed = marketReviewAdjudicationSchema.safeParse(input.raw);
  const issues = parsed.success ? [] : formatZodIssues(parsed.error.issues);
  const valid = parsed.success && leakageKeys.length === 0;
  return resultPayload(valid ? 0 : 2, {
    command: "validate-adjudication",
    valid,
    leakageKeys,
    issues,
  });
};
