import { describe, expect, it } from "vitest";
import { optimizeSamPromptContext } from "./samContextOptimizer";

type Prompt = Parameters<typeof optimizeSamPromptContext>[0];
type AssistantMessage = Extract<Prompt[number], { role: "assistant" }>;
type ToolMessage = Extract<Prompt[number], { role: "tool" }>;
type ResultPart = Extract<
  ToolMessage["content"][number],
  { type: "tool-result" }
>;
type JsonValue = Extract<ResultPart["output"], { type: "json" }>["value"];

const ENCODER = new TextEncoder();

function bytesOf(value: unknown): number {
  return ENCODER.encode(JSON.stringify(value)).length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function system(content: string) {
  return { role: "system" as const, content };
}

function user(content: string) {
  return {
    role: "user" as const,
    content: [{ type: "text" as const, text: content }],
  };
}

function calls(
  parts: Array<{ toolCallId: string; toolName: string; input: unknown }>,
) {
  return {
    role: "assistant" as const,
    content: parts.map((part): AssistantMessage["content"][number] => ({
      type: "tool-call",
      toolCallId: part.toolCallId,
      toolName: part.toolName,
      input: part.input,
    })),
  };
}

function results(
  parts: Array<{ toolCallId: string; toolName: string; value: JsonValue }>,
) {
  return {
    role: "tool" as const,
    content: parts.map((part): ToolMessage["content"][number] => ({
      type: "tool-result",
      toolCallId: part.toolCallId,
      toolName: part.toolName,
      output: { type: "json", value: part.value },
    })),
  };
}

function resultPartOf(prompt: Prompt, toolCallId: string): ResultPart {
  for (const message of prompt) {
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.type === "tool-result" && part.toolCallId === toolCallId)
        return part;
    }
  }
  throw new Error(`missing tool result ${toolCallId}`);
}

function jsonValueOf(prompt: Prompt, toolCallId: string): unknown {
  const part = resultPartOf(prompt, toolCallId);
  if (part.output.type !== "json")
    throw new Error(`expected json output for ${toolCallId}`);
  return part.output.value;
}

function rows(count: number, prefix: string) {
  return Array.from({ length: count }, (_, i) => ({ q: `${prefix}-${i}` }));
}

describe("optimizeSamPromptContext", () => {
  it("drops repeated identical system messages while keeping the first", () => {
    const prompt = [
      system("You are SAM. Answer in Arabic."),
      system("You are SAM. Answer in Arabic."),
      user("first turn"),
      system("You are SAM. Answer in Arabic."),
    ];
    const { prompt: optimized, metrics } = optimizeSamPromptContext(prompt);
    const systems = optimized.filter((message) => message.role === "system");
    expect(systems).toHaveLength(1);
    expect(systems[0]).toBe(prompt[0]);
    expect(metrics.deduplicatedItems).toBe(2);
    expect(metrics.contextSizeAfter).toBeLessThan(metrics.contextSizeBefore);
    expect(metrics.deduplicatedContentSize).toBe(
      metrics.contextSizeBefore - metrics.contextSizeAfter,
    );
  });

  it("keeps distinct system messages and returns the same reference when nothing changes", () => {
    const prompt = [system("A"), system("B"), user("hi")];
    const { prompt: optimized, metrics } = optimizeSamPromptContext(prompt);
    expect(optimized).toBe(prompt);
    expect(optimized.filter((m) => m.role === "system")).toHaveLength(2);
    expect(metrics.deduplicatedItems).toBe(0);
    expect(metrics.contextSizeAfter).toBe(metrics.contextSizeBefore);
    expect(metrics.deduplicatedContentSize).toBe(0);
  });

  it("compacts prior-turn oversized tool results into provenance digests", () => {
    const savedRows = rows(60, "kw");
    const bigValue = {
      summary:
        "Saved keywords (60 of 60):\n" +
        savedRows.map((row) => `- ${row.q}  vol:1`).join("\n"),
      data: {
        projectId: "p1",
        domain: "example.com",
        locationCode: 2840,
        languageCode: "en",
        ok: true,
        totalCount: 60,
        source: "keyword_metrics",
        freshness: "fresh",
        fetchedAt: "2026-01-15",
        collectedAt: "2026-02-05",
        rows: savedRows,
      },
    };
    expect(bytesOf(bigValue)).toBeGreaterThan(1500);

    const prompt = [
      system("sys"),
      user("turn one"),
      calls([
        {
          toolCallId: "c1",
          toolName: "list_saved_keywords",
          input: { limit: 100 },
        },
      ]),
      results([
        { toolCallId: "c1", toolName: "list_saved_keywords", value: bigValue },
      ]),
      user("turn two"),
    ];
    const { prompt: optimized, metrics } = optimizeSamPromptContext(prompt);

    // The original prompt object is never mutated.
    expect(jsonValueOf(prompt, "c1")).toEqual(bigValue);

    const part = resultPartOf(optimized, "c1");
    expect(part.toolCallId).toBe("c1");
    expect(part.toolName).toBe("list_saved_keywords");
    expect(part.output.type).toBe("json");

    const digest = jsonValueOf(optimized, "c1");
    if (!isRecord(digest)) throw new Error("expected digest record");
    expect(digest.historicalCompacted).toBe(true);
    expect(digest.toolName).toBe("list_saved_keywords");
    expect(digest.projectId).toBe("p1");
    expect(digest.domain).toBe("example.com");
    expect(digest.locationCode).toBe(2840);
    expect(digest.languageCode).toBe("en");
    expect(digest.ok).toBe(true);
    expect(digest.totalCount).toBe(60);
    expect(digest.source).toBe("keyword_metrics");
    expect(digest.freshness).toBe("fresh");
    expect(digest.fetchedAt).toBe("2026-01-15");
    expect(digest.collectedAt).toBe("2026-02-05");
    const concise = digest.conciseSummary;
    expect(
      typeof concise === "string" ? concise.length : 0,
    ).toBeLessThanOrEqual(400);
    expect(digest.note).toContain("re-call tool");
    expect(metrics.deduplicatedContentSize).toBeGreaterThan(0);
  });

  it("keeps current-turn oversized tool results intact (same reference)", () => {
    const bigValue = { items: rows(80, "kgr") };
    const prompt = [
      user("turn one"),
      calls([
        {
          toolCallId: "c1",
          toolName: "get_kgr_cached_intelligence",
          input: { query: "x" },
        },
      ]),
      results([
        {
          toolCallId: "c1",
          toolName: "get_kgr_cached_intelligence",
          value: bigValue,
        },
      ]),
    ];
    const { prompt: optimized, metrics } = optimizeSamPromptContext(prompt);
    expect(optimized).toBe(prompt);
    expect(metrics.deduplicatedItems).toBe(0);
    expect(metrics.deduplicatedContentSize).toBe(0);
  });

  it("replaces an earlier duplicate tool result with a supersession stub, keeping the latest intact", () => {
    const input = { market: "us", query: "seo tools" };
    const valueA = { ok: true, rowCount: 40, rows: rows(40, "a") };
    const valueB = { ok: true, rowCount: 44, rows: rows(44, "b") };
    const prompt = [
      user("pull the data"),
      calls([
        { toolCallId: "c1", toolName: "get_serp_results", input },
        { toolCallId: "c2", toolName: "get_serp_results", input },
      ]),
      results([
        { toolCallId: "c1", toolName: "get_serp_results", value: valueA },
        { toolCallId: "c2", toolName: "get_serp_results", value: valueB },
      ]),
    ];
    const { prompt: optimized, metrics } = optimizeSamPromptContext(prompt);

    const stub = jsonValueOf(optimized, "c1");
    if (!isRecord(stub)) throw new Error("expected stub record");
    expect(stub.deduplicated).toBe(true);
    expect(stub.toolName).toBe("get_serp_results");
    expect(stub.supersededByToolCallId).toBe("c2");
    expect(
      typeof stub.originalBytes === "number" ? stub.originalBytes : 0,
    ).toBeGreaterThan(0);
    expect(stub.note).toContain("superseded");

    // The latest execution keeps its full output.
    expect(jsonValueOf(optimized, "c2")).toEqual(valueB);
    // The paired assistant tool-call parts survive untouched.
    const assistant = optimized.find((m) => m.role === "assistant");
    if (!assistant || assistant.role !== "assistant")
      throw new Error("expected assistant message");
    const callIds = assistant.content
      .filter((part) => part.type === "tool-call")
      .map((part) => (part.type === "tool-call" ? part.toolCallId : ""));
    expect(callIds).toEqual(["c1", "c2"]);
    expect(metrics.deduplicatedItems).toBe(1);
    expect(metrics.deduplicatedContentSize).toBe(
      metrics.contextSizeBefore - metrics.contextSizeAfter,
    );
  });

  it("never merges calls with different arguments or markets", () => {
    const valueUS = { ok: true, market: "us", rows: rows(40, "us") };
    const valueGB = { ok: true, market: "gb", rows: rows(40, "gb") };
    const prompt = [
      user("compare markets"),
      calls([
        {
          toolCallId: "c1",
          toolName: "get_serp_results",
          input: { market: "us" },
        },
        {
          toolCallId: "c2",
          toolName: "get_serp_results",
          input: { market: "gb" },
        },
      ]),
      results([
        { toolCallId: "c1", toolName: "get_serp_results", value: valueUS },
        { toolCallId: "c2", toolName: "get_serp_results", value: valueGB },
      ]),
    ];
    const { prompt: optimized, metrics } = optimizeSamPromptContext(prompt);
    expect(jsonValueOf(optimized, "c1")).toEqual(valueUS);
    expect(jsonValueOf(optimized, "c2")).toEqual(valueGB);
    expect(metrics.deduplicatedItems).toBe(0);
    expect(optimized).toBe(prompt);
  });

  it("never deduplicates fresh read tools when their outputs differ", () => {
    const input = { auditId: "a1" };
    const running = {
      status: "running",
      pagesCrawled: 3,
      log: rows(40, "running").map((row) => row.q),
    };
    const done = {
      status: "completed",
      pagesCrawled: 120,
      log: rows(40, "done").map((row) => row.q),
    };
    const prompt = [
      user("start and check"),
      calls([
        { toolCallId: "c1", toolName: "get_audit_status", input },
        { toolCallId: "c2", toolName: "get_audit_status", input },
      ]),
      results([
        { toolCallId: "c1", toolName: "get_audit_status", value: running },
        { toolCallId: "c2", toolName: "get_audit_status", value: done },
      ]),
    ];
    const { prompt: optimized } = optimizeSamPromptContext(prompt);
    expect(jsonValueOf(optimized, "c1")).toEqual(running);
    expect(jsonValueOf(optimized, "c2")).toEqual(done);
  });

  it("deduplicates fresh read tools when their outputs are identical", () => {
    const identical = {
      status: "running",
      pagesCrawled: 3,
      log: rows(40, "line").map((row) => row.q),
    };
    const prompt = [
      user("check twice"),
      calls([
        {
          toolCallId: "c1",
          toolName: "list_autopilot_runs",
          input: { limit: 10 },
        },
        {
          toolCallId: "c2",
          toolName: "list_autopilot_runs",
          input: { limit: 10 },
        },
      ]),
      results([
        {
          toolCallId: "c1",
          toolName: "list_autopilot_runs",
          value: identical,
        },
        {
          toolCallId: "c2",
          toolName: "list_autopilot_runs",
          value: identical,
        },
      ]),
    ];
    const { prompt: optimized } = optimizeSamPromptContext(prompt);
    const stub = jsonValueOf(optimized, "c1");
    expect(isRecord(stub) && stub.deduplicated).toBe(true);
    expect(jsonValueOf(optimized, "c2")).toEqual(identical);
  });

  it("trims redundant summary copies inside a tool result while keeping structured rows", () => {
    const tableRows = Array.from({ length: 100 }, (_, i) => ({
      keyword: `kw-${i}`,
      clicks: i,
    }));
    const summary =
      "Saved keywords (100 of 100):\n" +
      tableRows.map((row) => `- ${row.keyword}  vol:${row.clicks}`).join("\n");
    expect(bytesOf(summary)).toBeGreaterThan(1200);

    const value = { summary, data: { rows: tableRows, totalCount: 100 } };
    const prompt = [
      user("show me"),
      calls([{ toolCallId: "c1", toolName: "list_saved_keywords", input: {} }]),
      results([{ toolCallId: "c1", toolName: "list_saved_keywords", value }]),
    ];
    const { prompt: optimized, metrics } = optimizeSamPromptContext(prompt);

    const trimmed = jsonValueOf(optimized, "c1");
    if (!isRecord(trimmed)) throw new Error("expected trimmed record");
    const trimmedSummary =
      typeof trimmed.summary === "string" ? trimmed.summary : "";
    expect(trimmedSummary).toContain(
      "[tabular summary omitted in model context; structured rows present in data]",
    );
    expect(trimmedSummary.startsWith("Saved keywords (100 of 100):")).toBe(
      true,
    );
    // Header (first 2 lines, ≤300 chars) + the omission note.
    expect(trimmedSummary.length).toBeLessThanOrEqual(300 + 80);
    expect(trimmedSummary).not.toContain("kw-99");
    const data = isRecord(trimmed.data) ? trimmed.data : undefined;
    const keptRows = data && Array.isArray(data.rows) ? data.rows : [];
    expect(keptRows).toEqual(tableRows);
    expect(metrics.deduplicatedItems).toBe(1);
  });

  it("replaces oversized markdownFallback when structured recommendations exist", () => {
    const recommendations = [
      { id: "r1", title: "Fix title tags", impact: "high" },
      { id: "r2", title: "Add internal links", impact: "medium" },
      { id: "r3", title: "Refresh thin pages", impact: "medium" },
    ];
    const markdownFallback = `# SEO report\n${"|- long markdown table row that duplicates the recommendations —|\n".repeat(80)}`;
    expect(bytesOf(markdownFallback)).toBeGreaterThan(1000);

    const value = {
      recommendations,
      markdownFallback,
      measuredOverview: { clicks: 10, impressions: 400 },
    };
    const prompt = [
      user("analyze"),
      calls([
        {
          toolCallId: "c1",
          toolName: "analyze_seo_project",
          input: { focus: "action_plan" },
        },
      ]),
      results([{ toolCallId: "c1", toolName: "analyze_seo_project", value }]),
    ];
    const { prompt: optimized } = optimizeSamPromptContext(prompt);

    const trimmed = jsonValueOf(optimized, "c1");
    if (!isRecord(trimmed)) throw new Error("expected trimmed record");
    expect(trimmed.markdownFallback).toBe(
      "[omitted in model context; structured recommendations and measuredOverview present]",
    );
    expect(trimmed.recommendations).toEqual(recommendations);
    expect(trimmed.measuredOverview).toEqual({
      clicks: 10,
      impressions: 400,
    });
  });

  it("leaves a single current-turn 360 KB get_kgr_cached_intelligence result untouched", () => {
    const largeToolResult = "أ".repeat(120_000) + "a".repeat(120_000);
    const value = {
      items: [{ keyword: "لاند سكيب حدائق", data: largeToolResult }],
    };
    const prompt = [
      system("sys"),
      user("أعطني التقرير الشامل"),
      calls([
        {
          toolCallId: "t1",
          toolName: "get_kgr_cached_intelligence",
          input: { query: "لاند سكيب" },
        },
      ]),
      results([
        {
          toolCallId: "t1",
          toolName: "get_kgr_cached_intelligence",
          value,
        },
      ]),
    ];
    const { prompt: optimized, metrics } = optimizeSamPromptContext(prompt);
    expect(optimized).toBe(prompt);
    expect(metrics.contextSizeBefore).toBe(bytesOf(prompt));
    expect(metrics.contextSizeAfter).toBe(metrics.contextSizeBefore);
    expect(metrics.deduplicatedContentSize).toBe(0);
    expect(metrics.deduplicatedItems).toBe(0);
  });

  it("preserves the role sequence and every user message reference-identically", () => {
    const u1 = user("one");
    const u2 = user("two");
    const prompt = [
      system("S"),
      u1,
      calls([{ toolCallId: "c1", toolName: "small_tool", input: {} }]),
      results([
        { toolCallId: "c1", toolName: "small_tool", value: { ok: true } },
      ]),
      u2,
    ];
    const { prompt: optimized } = optimizeSamPromptContext(prompt);
    expect(optimized.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "user",
    ]);
    expect(optimized[1]).toBe(u1);
    expect(optimized[4]).toBe(u2);
    // The small prior-turn result (below the compaction threshold) is intact.
    expect(jsonValueOf(optimized, "c1")).toEqual({ ok: true });
  });
});
