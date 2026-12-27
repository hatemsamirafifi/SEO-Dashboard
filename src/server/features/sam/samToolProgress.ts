// Runtime inspection helpers for SAM-3 progress fidelity.
//
// Tool results are untrusted runtime values: read coverage / dataset coverage
// fields defensively (no type assertions) so the durable task checkpoint and
// progress guard observe real evidence and pending dataset cursors. Also reads
// numeric token usage from step contexts for continuation accounting.

import {
  samEvidenceRefSchema,
  type SamDatasetCursor,
  type SamEvidenceRef,
} from "@/shared/samTaskState";

export type SamToolProgress = {
  evidence: SamEvidenceRef | null;
  datasetCursor: SamDatasetCursor | null;
};

const PROVENANCE_SCHEMA = samEvidenceRefSchema.shape.provenance;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(
  record: Record<string, unknown>,
  key: string,
): string | null {
  const value = record[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function readNumber(
  record: Record<string, unknown>,
  key: string,
): number | null {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.round(value));
}

function readBoolean(
  record: Record<string, unknown>,
  key: string,
): boolean | null {
  const value = record[key];
  return typeof value === "boolean" ? value : null;
}

function shortHash(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function inferProvenance(
  toolName: string,
  dataset: string | null,
): SamEvidenceRef["provenance"] {
  if (
    toolName === "web_fetch" ||
    toolName === "analyze_page" ||
    toolName === "crawl_website" ||
    toolName === "inspect_robots" ||
    toolName === "discover_sitemap"
  ) {
    return "public_web_observation";
  }
  if (
    toolName === "web_search" ||
    toolName === "research_serp" ||
    toolName === "discover_competitors" ||
    toolName === "find_serp_competitors"
  ) {
    return "public_search_observation";
  }
  if (
    dataset === "saved_keywords" ||
    dataset === "gsc_queries" ||
    dataset === "gsc_pages" ||
    toolName === "process_complete_dataset" ||
    toolName === "get_search_console_performance"
  ) {
    return "first_party_observation";
  }
  return "unknown";
}

function resolveProvenance(
  candidates: Array<string | null>,
  toolName: string,
  dataset: string | null,
): SamEvidenceRef["provenance"] {
  for (const candidate of candidates) {
    if (candidate === null) continue;
    const parsed = PROVENANCE_SCHEMA.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  return inferProvenance(toolName, dataset);
}

function findCoverageRecord(
  result: Record<string, unknown>,
): Record<string, unknown> | null {
  const containers: Array<Record<string, unknown>> = [result];
  if (isRecord(result.data)) containers.push(result.data);
  if (isRecord(result.result)) containers.push(result.result);
  for (const container of containers) {
    if (isRecord(container.coverage)) return container.coverage;
    if (isRecord(container.datasetCoverage)) return container.datasetCoverage;
  }
  return null;
}

function isFailedResult(result: Record<string, unknown>): boolean {
  return (
    result.ok === false ||
    result.available === false ||
    result.blocked === true
  );
}

function resolveEvidenceLabel(
  toolName: string,
  result: Record<string, unknown>,
  dataset: string | null,
): string {
  const page = isRecord(result.page) ? result.page : null;
  const candidate =
    readString(result, "query") ??
    (page
      ? (readString(page, "url") ?? readString(page, "title"))
      : null) ??
    readString(result, "url") ??
    dataset ??
    toolName;
  return `${toolName}: ${candidate}`.slice(0, 200);
}

export function extractSamToolProgress(input: {
  toolName: string;
  args: unknown;
  result: unknown;
  now?: Date;
}): SamToolProgress {
  const { toolName, args, result } = input;
  if (!isRecord(result) || isFailedResult(result)) {
    return { evidence: null, datasetCursor: null };
  }

  const coverage = findCoverageRecord(result);
  const datasetField =
    readString(result, "dataset") ??
    (coverage ? readString(coverage, "dataset") : null);
  const datasetKey = (
    datasetField ? `${toolName}:${datasetField}` : toolName
  ).slice(0, 160);

  const argsKey = shortHash(JSON.stringify(args ?? null).slice(0, 500));
  const evidence: SamEvidenceRef = {
    id: `ev_${toolName.slice(0, 48)}_${argsKey}`.slice(0, 120),
    source: toolName.slice(0, 80),
    label: resolveEvidenceLabel(toolName, result, datasetField),
    provenance: resolveProvenance(
      [
        coverage ? readString(coverage, "provenance") : null,
        readString(result, "provenance"),
      ],
      toolName,
      datasetField,
    ),
    observedAt: (input.now ?? new Date()).toISOString(),
  };

  if (!coverage) {
    return { evidence, datasetCursor: null };
  }

  const hasMore =
    readBoolean(coverage, "hasMore") ?? readBoolean(result, "hasMore");
  const isComplete =
    readBoolean(coverage, "isComplete") ??
    readBoolean(coverage, "complete") ??
    readBoolean(result, "complete");
  const nextCursor =
    readString(coverage, "nextCursor") ?? readString(result, "nextCursor");
  const retrievedRows =
    readNumber(coverage, "retrievedRows") ??
    readNumber(coverage, "processedRows") ??
    readNumber(coverage, "totalCrawled") ??
    readNumber(result, "retrievedRows") ??
    0;
  const uniqueRows =
    readNumber(coverage, "uniqueRows") ?? retrievedRows;
  const duplicateRows = readNumber(coverage, "duplicateRows") ?? 0;
  const omittedRows = readNumber(coverage, "omittedRows") ?? 0;
  const totalAvailableRows =
    readNumber(coverage, "totalAvailableRows") ??
    readNumber(coverage, "totalDiscovered") ??
    readNumber(result, "totalAvailableRows");
  const complete =
    isComplete === true ||
    (isComplete === null &&
      hasMore === false &&
      nextCursor === null &&
      omittedRows === 0);

  const datasetCursor: SamDatasetCursor = {
    datasetKey,
    nextCursor,
    retrievedRows,
    totalAvailableRows,
    uniqueRows,
    duplicateRows,
    omittedRows,
    completed: complete,
  };

  return { evidence, datasetCursor };
}

function readUsageNumber(
  usage: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): number {
  for (const key of keys) {
    const value = usage[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return Math.round(value);
    }
  }
  return 0;
}

export function extractStepTokenUsage(usage: unknown): {
  inputTokens: number;
  outputTokens: number;
} {
  if (!isRecord(usage)) return { inputTokens: 0, outputTokens: 0 };
  return {
    inputTokens: readUsageNumber(usage, ["inputTokens", "promptTokens"]),
    outputTokens: readUsageNumber(usage, ["outputTokens", "completionTokens"]),
  };
}
