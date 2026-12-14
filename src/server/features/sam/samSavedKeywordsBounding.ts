// Agent-side bounding for `list_saved_keywords` output.
//
// The public MCP tool serves the full product contract: every saved row with
// its complete 12-month `monthlySearches` history, its `projectId`, and full
// tag objects, plus a text summary that lists every row. Live telemetry
// measured one 179-keyword call at 361,808 bytes — 78.5% of it trend arrays —
// which pushed the next step's input to ~150k+ tokens and made the streaming
// client re-clone a multi-hundred-KB tool part per chunk.
//
// This module bounds ONLY the agent's copy (via adaptMcpTool postProcess),
// mirroring boundAgentGscOutput / boundAgentKeywordResearchOutput. The MCP
// route, the product UI, and KeywordResearchService stay untouched. It never
// fabricates numbers: every count in the regenerated summary comes from the
// returned rows or the payload's own totalCount. Compaction keeps every field
// the model reasons over (identity, market, metrics, freshness, KGR and
// provenance scalars, tag names) and drops only bulk it cannot use row-by-row:
// trend arrays, the per-row projectId (session scope), and tag metadata.

/** Max saved-keyword rows carried into the agent transcript per call. */
export const SAM_SAVED_KEYWORDS_AGENT_ROW_LIMIT = 150;

/** Max serialized UTF-8 bytes the compacted `rows` array may occupy. */
export const SAM_SAVED_KEYWORDS_MAX_BYTES = 48_000;

// Critical analytical/provenance fields preserved on every compacted row, in
// canonical order. Copied verbatim — never recomputed.
const ROW_CRITICAL_FIELDS = [
  "id",
  "keyword",
  "locationCode",
  "languageCode",
  "searchVolume",
  "keywordDifficulty",
  "cpc",
  "competition",
  "intent",
  "fetchedAt",
  "createdAt",
] as const;

// Fields with dedicated handling (tags flattened, kgr compacted) or that are
// explicitly dropped: projectId is session scope, monthlySearches is the bulk
// this bound exists to remove, and googleAdsPlanner repeats the trend arrays.
const ROW_SPECIAL_FIELDS = new Set([
  "tags",
  "kgr",
  "projectId",
  "monthlySearches",
  "googleAdsPlanner",
]);

// Nested KeywordKgrData scalars worth keeping on the compacted row.
const KGR_SCALAR_FIELDS = [
  "status",
  "classification",
  "kgr",
  "roundedKgr",
  "allintitleCount",
  "monthlySearchVolume",
  "confidence",
  "isStale",
] as const;

const KGR_PROVENANCE_FIELDS = ["source", "freshness", "observedAt"] as const;

const encoder = new TextEncoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isScalarValue(
  value: unknown,
): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function jsonBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}

/** Flatten tag objects/strings into plain tag names (never fabricated). */
function tagNamesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && entry.length > 0) names.push(entry);
    else if (
      isRecord(entry) &&
      typeof entry.name === "string" &&
      entry.name.length > 0
    )
      names.push(entry.name);
  }
  return names;
}

/** Compact a nested KeywordKgrData object down to its analytical scalars. */
function compactKgr(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value) || Array.isArray(value)) return undefined;
  const compact: Record<string, unknown> = {};
  for (const field of KGR_SCALAR_FIELDS) {
    if (isScalarValue(value[field])) compact[field] = value[field];
  }
  const provenance = isRecord(value.volumeProvenance)
    ? value.volumeProvenance
    : undefined;
  if (provenance) {
    for (const field of KGR_PROVENANCE_FIELDS) {
      if (isScalarValue(provenance[field])) compact[field] = provenance[field];
    }
  }
  return Object.keys(compact).length > 0 ? compact : undefined;
}

/**
 * Compact one saved-keyword row: critical fields verbatim, any other scalar
 * KGR/provenance/freshness fields (allintitleCount, kgr, kgrClassification,
 * source, volumeProvenance, freshness, domain, …) preserved when present,
 * tags flattened to names, nested KGR data reduced to scalars, and the trend
 * arrays / projectId / tag metadata dropped.
 */
function compactSavedKeywordRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const compacted: Record<string, unknown> = {};
  for (const field of ROW_CRITICAL_FIELDS) {
    if (row[field] !== undefined) compacted[field] = row[field];
  }
  for (const [key, value] of Object.entries(row)) {
    if (key in compacted || ROW_SPECIAL_FIELDS.has(key)) continue;
    if (isScalarValue(value)) compacted[key] = value;
  }
  const tagNames = tagNamesOf(row.tags);
  if (tagNames.length > 0) compacted.tags = tagNames;
  const kgr = compactKgr(row.kgr);
  if (kgr) compacted.kgr = kgr;
  return compacted;
}

/**
 * Slice to the agent row limit, then trim proportionally until the compacted
 * rows fit the byte budget. Always keeps at least one row when input was
 * non-empty. Never drops fields from the rows it keeps.
 */
function boundRowsToBudget(
  rows: Record<string, unknown>[],
): Record<string, unknown>[] {
  let bounded = rows.slice(0, SAM_SAVED_KEYWORDS_AGENT_ROW_LIMIT);
  let bytes = jsonBytes(bounded);
  while (bytes > SAM_SAVED_KEYWORDS_MAX_BYTES && bounded.length > 1) {
    const keep = Math.max(
      1,
      Math.floor((bounded.length * SAM_SAVED_KEYWORDS_MAX_BYTES) / bytes),
    );
    bounded = bounded.slice(0, Math.min(keep, bounded.length - 1));
    bytes = jsonBytes(bounded);
  }
  return bounded;
}

/** Distinct `locationCode/languageCode` markets visible on the kept rows. */
function distinctMarkets(
  rows: Record<string, unknown>[],
  limit: number,
): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    if (
      typeof row.locationCode !== "number" ||
      typeof row.languageCode !== "string"
    )
      continue;
    if (
      !seen.has(`${row.locationCode}/${row.languageCode}`) &&
      seen.size < limit
    )
      seen.add(`${row.locationCode}/${row.languageCode}`);
  }
  return [...seen];
}

/** Distinct tag names on the kept rows, capped to keep the summary short. */
function distinctRowTags(
  rows: Record<string, unknown>[],
  limit: number,
): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    for (const name of tagNamesOf(row.tags)) {
      if (seen.size >= limit) return [...seen];
      seen.add(name);
    }
  }
  return [...seen];
}

/**
 * Regenerated summary: 1–3 concise lines computed strictly from the bounded
 * rows and the payload's own totalCount. Never lists the rows again next to
 * the JSON `data.rows` — that duplication is the payload this bound removes.
 */
function buildAgentSummary(input: {
  boundedRows: Record<string, unknown>[];
  agentRowCount: number;
  totalCount: number;
  agentTruncated: boolean;
}): string {
  const lines = [
    `Saved keywords: ${input.agentRowCount} of ${input.totalCount} rows returned in compacted agent form — per-keyword monthlySearches 12-month trend arrays were omitted to keep the context small.`,
  ];
  const markets = distinctMarkets(input.boundedRows, 6);
  const tags = distinctRowTags(input.boundedRows, 12);
  const facts: string[] = [];
  if (markets.length > 0)
    facts.push(`Markets on returned rows: ${markets.join(", ")}`);
  if (tags.length > 0) facts.push(`Tags on returned rows: ${tags.join(", ")}`);
  if (facts.length > 0) lines.push(`${facts.join(". ")}.`);
  if (input.agentTruncated) {
    lines.push(
      "Rows were truncated for the agent context — call list_saved_keywords again with the `search` filter, `tags` filters, or `limit` (50/100/250) to pull specific slices; the full dataset is in the project's Saved keywords page.",
    );
  }
  return lines.join("\n");
}

function hasTextContent(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.some((part) => isRecord(part) && part.type === "text")
  );
}

/**
 * Bound one SAM `list_saved_keywords` output. Pure: same input → same output.
 * Passes through non-object payloads, error payloads (`data.ok === false`),
 * and outputs without a `rows` array untouched. Supports both the adapted
 * `{ summary, data }` shape and the raw `{ content, structuredContent }`
 * CallToolResult shape. When bounding applies, `data.rows` is compacted and
 * sliced, compaction flags are added (computed only from actual rows and the
 * payload's own totalCount), and the summary is regenerated without
 * duplicating the rows as text.
 */
export function boundAgentSavedKeywordsOutput(output: unknown): unknown {
  if (!isRecord(output)) return output;
  const data = isRecord(output.data)
    ? output.data
    : isRecord(output.structuredContent)
      ? output.structuredContent
      : undefined;
  if (!data || data.ok === false || !Array.isArray(data.rows)) return output;

  const originalRows: unknown[] = data.rows;
  const compacted: Record<string, unknown>[] = [];
  for (const row of originalRows) {
    if (isRecord(row) && !Array.isArray(row)) {
      compacted.push(compactSavedKeywordRow(row));
    }
  }
  const boundedRows = boundRowsToBudget(compacted);
  const totalCount =
    typeof data.totalCount === "number" ? data.totalCount : originalRows.length;
  const agentTruncated =
    boundedRows.length < originalRows.length || totalCount > boundedRows.length;

  const newData: Record<string, unknown> = {
    ...data,
    rows: boundedRows,
    agentCompacted: true,
    monthlyTrendOmitted: true,
    agentRowCount: boundedRows.length,
    totalCount,
    agentTruncated,
  };
  const summary = buildAgentSummary({
    boundedRows: boundedRows.filter((row) => isRecord(row)),
    agentRowCount: boundedRows.length,
    totalCount,
    agentTruncated,
  });

  const result: Record<string, unknown> = { ...output, summary };
  if (isRecord(output.data)) result.data = newData;
  if (isRecord(output.structuredContent)) result.structuredContent = newData;
  if (hasTextContent(output.content))
    result.content = [{ type: "text", text: summary }];
  return result;
}
