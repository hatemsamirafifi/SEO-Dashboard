import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MARKET_LEVEL_KD_ENGINE_C_PIN } from "../src/server/lib/keyword-difficulty/market-level-kd-contract";
import { parseArgs } from "./cli-utils";

export type StudyCommandIo = {
  readFileSync: (filePath: string, encoding: "utf8") => string;
  writeFileSync: (filePath: string, data: string, encoding?: "utf8") => void;
  mkdirSync: (dirPath: string, options?: { recursive?: boolean }) => void;
  existsSync: (filePath: string) => boolean;
};

export type StudyCommandResult = {
  exitCode: number;
  payload: Record<string, unknown>;
};

export type StudyCommandContext = {
  options: Record<string, string>;
  io: StudyCommandIo;
};

export type StudyCommandHandler = (
  context: StudyCommandContext,
) => StudyCommandResult;

export type StudyProtocolLockState = {
  protocolApprovalStatus: "draft_unapproved" | "approved_and_frozen";
  frozenProtocolSha256: string | null;
  holdoutUnlockedForFinalEval: boolean;
};

export const DEFAULT_STUDY_IO: StudyCommandIo = {
  readFileSync: (filePath, encoding) => readFileSync(filePath, encoding),
  writeFileSync: (filePath, data, encoding = "utf8") =>
    writeFileSync(filePath, data, encoding),
  mkdirSync: (dirPath, options) => mkdirSync(dirPath, options),
  existsSync: (filePath) => existsSync(filePath),
};

export function isRecordValue(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function resultPayload(
  exitCode: number,
  payload: Record<string, unknown>,
): StudyCommandResult {
  return {
    exitCode,
    payload: {
      ...payload,
      engineCState: MARKET_LEVEL_KD_ENGINE_C_PIN,
      liveNetworkCalls: 0,
      executedRequests: 0,
    },
  };
}

export function parseCommandOptions(
  argv: readonly string[],
): Record<string, string> {
  return parseArgs([...argv]);
}

export function stringOption(
  options: Record<string, string>,
  name: string,
): string | undefined {
  const value = options[name];
  if (value === undefined || value === "true") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function requireStringOption(
  options: Record<string, string>,
  name: string,
): string {
  const value = stringOption(options, name);
  if (!value) throw new Error(`Missing required --${name}`);
  return value;
}

export function flagEnabled(
  options: Record<string, string>,
  name: string,
): boolean {
  const value = options[name];
  return value === "true" || value === "1";
}

export function computeRawSha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function readTextFile(
  io: StudyCommandIo,
  filePath: string,
  label: string,
): string {
  try {
    return io.readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(
      `Unable to read ${label} at ${filePath}: ${errorMessage(error)}`,
    );
  }
}

export function parseJsonContent(content: string, label: string): unknown {
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`Invalid JSON in ${label}: ${errorMessage(error)}`);
  }
}

export function readRequiredJson(
  context: StudyCommandContext,
  optionName: string,
  label: string,
): { filePath: string; raw: unknown } {
  const filePath = requireStringOption(context.options, optionName);
  const content = readTextFile(context.io, filePath, label);
  return { filePath, raw: parseJsonContent(content, `${label} (${filePath})`) };
}

export function readOptionalJson(
  context: StudyCommandContext,
  optionName: string,
  label: string,
): { filePath: string; raw: unknown } | null {
  const filePath = stringOption(context.options, optionName);
  if (!filePath) return null;
  const content = readTextFile(context.io, filePath, label);
  return { filePath, raw: parseJsonContent(content, `${label} (${filePath})`) };
}

export function writeTextFile(
  io: StudyCommandIo,
  filePath: string,
  content: string,
): void {
  const parent = path.dirname(filePath);
  if (parent && parent !== ".") io.mkdirSync(parent, { recursive: true });
  io.writeFileSync(filePath, content, "utf8");
}

export function prettyJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function extractArrayValue(
  value: unknown,
  keys: readonly string[],
): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!isRecordValue(value)) return null;
  for (const key of keys) {
    const candidate = value[key];
    if (Array.isArray(candidate)) return candidate;
  }
  return null;
}

export function flattenPartitionCases(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!isRecordValue(value)) return null;
  if (Array.isArray(value.cases)) return value.cases;
  const development = value.development;
  const calibration = value.calibration;
  const holdout = value.holdout;
  if (
    Array.isArray(development) &&
    Array.isArray(calibration) &&
    Array.isArray(holdout)
  ) {
    return [...development, ...calibration, ...holdout];
  }
  return null;
}

export function normalizeProtocolLockState(
  raw: unknown,
): StudyProtocolLockState {
  if (!isRecordValue(raw)) throw new Error("Lock file must be a JSON object");
  const container = isRecordValue(raw.lockState)
    ? raw.lockState
    : isRecordValue(raw.lockArtifact)
      ? raw.lockArtifact
      : raw;
  const statusRaw = container.protocolApprovalStatus;
  const protocolApprovalStatus =
    statusRaw === "approved_and_frozen"
      ? "approved_and_frozen"
      : "draft_unapproved";
  const shaRaw = container.frozenProtocolSha256 ?? container.protocolSha256;
  const frozenProtocolSha256 =
    typeof shaRaw === "string" && shaRaw.trim().length > 0
      ? shaRaw.trim()
      : null;
  return {
    protocolApprovalStatus,
    frozenProtocolSha256,
    holdoutUnlockedForFinalEval: container.holdoutUnlockedForFinalEval === true,
  };
}

export function formatZodIssues(
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): string[] {
  return issues.map((issue) => {
    const issuePath = issue.path.map((segment) => String(segment)).join(".");
    return `${issuePath || "$"}: ${issue.message}`;
  });
}
