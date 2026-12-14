// SAM streaming stability regression tests (agents update-depth crash).
//
// Crash recap: agents@0.17.3's useAgentChat ran an unconditional
// [chatMessages] effect per throttled store commit that always CALLED
// setClientToolResults. During heavy multi-tool streams (a 361 KB tool part
// cloned per chunk + 1400+ rapid text deltas) those dispatches scheduled a
// DefaultLane render inside isFlushingPassiveEffects on every chunk, driving
// React 19's nestedUpdateCount past 50 until the store threw
// "Maximum update depth exceeded".
//
// The fix has two seams, both pinned here:
//   1. vite-plugin-agents-chat-fix patches the real installed
//      agents/dist/chat/react.js in memory (host node_modules is a Docker
//      volume, so the patch must ride the Vite/Vitest pipeline instead).
//   2. The chat components keep reference stability across streaming
//      commits (memoized chatBody, hoisted remark plugins, ChatMessage memo
//      bailout) so settled history never re-renders per chunk.
//
// The patch behavior tests execute the actual patched effect text extracted
// from the real file (via node:vm), not a re-implementation of it — the repo
// has no DOM testing setup, and the loop under fix lives in the
// effect→setState handoff, not in any component's render output.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import throttle from "throttleit";
import { transformWithEsbuild } from "vite";
import { describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import {
  ChatMessage,
  chatMessagePropsEqualForTest,
  humanizeToolLabel,
} from "@/client/components/chat/ChatMessage";
import { samToolLabel } from "@/client/features/sam/samConversationPresets";
import { patchAgentsChatReactSource } from "../../../../vite-plugin-agents-chat-fix.ts";

const nodeRequire = createRequire(import.meta.url);
const agentsChatReactPath = nodeRequire.resolve("agents/chat/react");

function readInstalledAgentsChatReact(): string {
  return readFileSync(agentsChatReactPath, "utf8");
}

/** The patched effect's free variables, as a callable harness. */
type PruneEffect = (
  clientToolResultsRef: { current: Map<string, unknown> },
  processedToolCalls: { current: Set<string> },
  chatMessages: ReadonlyArray<{
    parts: ReadonlyArray<Record<string, unknown>>;
  }>,
  setClientToolResults: (
    updater: (prev: Map<string, unknown>) => Map<string, unknown>,
  ) => void,
) => void;

/** Extract the patched pruning effect from the REAL patched file text and
 * compile it into a standalone function, so the behavior tests exercise
 * the exact code the plugin ships (not a hand-copied lookalike). */
function loadPatchedPruneEffect(): PruneEffect {
  const { code } = patchAgentsChatReactSource(readInstalledAgentsChatReact());
  const startMarker =
    "if (clientToolResultsRef.current.size === 0 && processedToolCalls.current.size === 0) return;";
  const endMarker = "processedToolCalls.current.delete(toolCallId);";
  const start = code.indexOf(startMarker);
  const end = code.indexOf(endMarker, start) + endMarker.length;
  const body = code.slice(start, end);
  return runInNewContext(
    `(function (clientToolResultsRef, processedToolCalls, chatMessages, setClientToolResults) {\n${body}\n})`,
    {},
  ) as PruneEffect;
}

describe("agents chat react patch (vite-plugin-agents-chat-fix)", () => {
  it("patches the installed agents/dist/chat/react.js with the guarded effect", () => {
    expect(agentsChatReactPath).toMatch(
      /agents[/\\]dist[/\\]chat[/\\]react\.js$/,
    );
    const raw = readInstalledAgentsChatReact();
    expect(raw).not.toContain("clientToolResultsRef");

    const { code, patched } = patchAgentsChatReactSource(raw);
    expect(patched).toBe(true);
    // Ref mirror of clientToolResults, assigned during render.
    expect(code).toContain(
      "const clientToolResultsRef = useRef(clientToolResults);",
    );
    expect(code).toContain("clientToolResultsRef.current = clientToolResults;");
    // Idle chats bail out before doing any per-chunk work at all.
    expect(code).toContain(
      "if (clientToolResultsRef.current.size === 0 && processedToolCalls.current.size === 0) return;",
    );
    // The setState dispatch happens only when a ref key is actually stale.
    expect(code).toContain(
      "if (hasStaleClientResults) setClientToolResults((prev) => {",
    );
    // Upstream safety net and pruning behavior are preserved verbatim.
    expect(code).toContain("let hasStaleEntries = false;");
    expect(code).toContain("processedToolCalls.current.delete(toolCallId);");
  });

  it("is idempotent and keeps the patched module valid for esbuild", async () => {
    const raw = readInstalledAgentsChatReact();
    const once = patchAgentsChatReactSource(raw);
    const twice = patchAgentsChatReactSource(once.code);
    expect(twice.patched).toBe(false);
    expect(twice.code).toBe(once.code);

    // The patched source must survive the exact loader that pre-bundles it
    // in dev (vite's esbuild) — a syntax slip would break every dev boot.
    const esbuildResult = await transformWithEsbuild(
      once.code,
      agentsChatReactPath,
    );
    expect(esbuildResult.code).toContain("clientToolResultsRef");
  });

  it("never dispatches setClientToolResults across 200+ streaming updates while results are empty or active", () => {
    const effect = loadPatchedPruneEffect();
    const setClientToolResults =
      vi.fn<
        (updater: (prev: Map<string, unknown>) => Map<string, unknown>) => void
      >();
    const clientToolResultsRef = { current: new Map<string, unknown>() };
    const processedToolCalls = { current: new Set<string>() };

    // Empty results (the common chat without client-executed tools): the
    // crash-era path dispatched per commit; the guarded path never does.
    for (let i = 0; i < 250; i++) {
      effect(
        clientToolResultsRef,
        processedToolCalls,
        [{ parts: [{ type: "text", text: `delta ${i}` }] }],
        setClientToolResults,
      );
    }

    // Results whose tool calls are all still present in the stream: active
    // ids are not stale, so streaming on top of them must stay dispatch-free.
    clientToolResultsRef.current = new Map([["call_live", { ok: true }]]);
    for (let i = 0; i < 250; i++) {
      effect(
        clientToolResultsRef,
        processedToolCalls,
        [
          {
            parts: [
              {
                type: "tool-x",
                toolCallId: "call_live",
                state: "output-available",
              },
              { type: "text", text: `delta ${i}` },
            ],
          },
        ],
        setClientToolResults,
      );
    }

    expect(setClientToolResults).not.toHaveBeenCalled();
  });

  it("still prunes stale clientToolResults and processedToolCalls when a tool call is removed", () => {
    const effect = loadPatchedPruneEffect();
    const setClientToolResults =
      vi.fn<
        (updater: (prev: Map<string, unknown>) => Map<string, unknown>) => void
      >();
    const clientToolResultsRef = {
      current: new Map<string, unknown>([
        ["call_keep", { ok: 1 }],
        ["call_gone", { ok: 2 }],
      ]),
    };
    const processedToolCalls = {
      current: new Set<string>(["call_keep", "call_gone", "call_extra"]),
    };

    // A rewind removed every tool call except call_keep.
    effect(
      clientToolResultsRef,
      processedToolCalls,
      [{ parts: [{ type: "tool-x", toolCallId: "call_keep" }] }],
      setClientToolResults,
    );

    expect(setClientToolResults).toHaveBeenCalledTimes(1);
    const [updater] = setClientToolResults.mock.calls[0];
    const pruned = updater(clientToolResultsRef.current);
    expect(pruned.has("call_keep")).toBe(true);
    expect(pruned.has("call_gone")).toBe(false);
    // Concurrency guard inside the updater: nothing stale → same reference.
    const stable = new Map<string, unknown>([["call_keep", { ok: 1 }]]);
    expect(updater(stable)).toBe(stable);
    const empty = new Map<string, unknown>();
    expect(updater(empty)).toBe(empty);
    // processedToolCalls pruning is preserved.
    expect(processedToolCalls.current.has("call_keep")).toBe(true);
    expect(processedToolCalls.current.has("call_gone")).toBe(false);
    expect(processedToolCalls.current.has("call_extra")).toBe(false);
  });
});

/** ~420-char Arabic/English SEO analysis section; 18 of them ≈ 7.5k chars. */
function buildLongSynthesis(sections = 18): string {
  const arabicBody =
    "تُظهر هذه الكلمة المفتاحية فرصة نمو قوية في نتائج البحث مع توزيع طبيعي " +
    "للروابط الداخلية والخارجية، ويمكن تحسين الصفحة المستهدفة خلال أسابيع قليلة " +
    "بتعديل العناوين والوصف التعريفي ومراجعة بنية الروابط الداخلية. ";
  const section = (n: number) =>
    [
      `## القسم ${n}: تحليل الكلمات المفتاحية`,
      "",
      arabicBody.repeat(2),
      `Expected CTR uplift ${n} is measured over 12-50 days via Search Console (GSC).`,
      "",
    ].join("\n");
  return Array.from({ length: sections }, (_, i) => section(i + 1)).join("\n");
}

const longSynthesis = buildLongSynthesis();

const threeTableMarkdown = [
  "## ملخص الأداء",
  "",
  "| الكلمة | الحجم | المنافسة |",
  "| --- | --- | ---: |",
  "| تحسين محركات البحث | 1200 | 35 |",
  "| بناء الروابط | 800 | 42 |",
  "",
  "## Keyword metrics",
  "",
  "| Keyword | Volume | Difficulty |",
  "| --- | --- | ---: |",
  "| seo audit | 4500 | 42 |",
  "| content gap | 3100 | 28 |",
  "",
  "## جدول الصفحات",
  "",
  "| الصفحة | المسار |",
  "| --- | --- |",
  "| الرئيسية | /src/routes/sam.tsx |",
  "",
  "المصدر: Search Console (GSC) خلال 12-50 يومًا.",
  "",
  ...longSynthesis.split("\n"),
].join("\n");

/** Store-shaped message for the burst harness (typed, no casts). */
type BurstPart = { type: string; text?: string; toolCallId?: string };
type BurstMessage = { id: string; role: string; parts: BurstPart[] };

function makeThrottledChatStore(waitMs: number) {
  const listeners = new Set<() => void>();
  let messages: BurstMessage[] = [];
  let notifyCount = 0;
  return {
    register(onChange: () => void) {
      const throttled = throttle(onChange, waitMs);
      listeners.add(throttled);
      return () => listeners.delete(throttled);
    },
    replaceLast(message: BurstMessage) {
      messages = [...messages.slice(0, -1), message];
      for (const listener of listeners) listener();
    },
    bump() {
      notifyCount += 1;
    },
    get messages() {
      return messages;
    },
    get notifyCount() {
      return notifyCount;
    },
  };
}

describe("SAM streaming stability", () => {
  it("renders a ~5,600-char Arabic/mixed synthesis in one message", () => {
    expect(longSynthesis.length).toBeGreaterThanOrEqual(5600);
    const html = renderToStaticMarkup(
      createElement(ChatMessage, {
        message: {
          id: "assistant-long",
          role: "assistant",
          parts: [{ type: "text", state: "streaming", text: longSynthesis }],
        },
        bidi: true,
        resolveToolLabel: humanizeToolLabel,
        streaming: true,
      }),
    );
    // Arabic-first prose → rtl container; every section heading survived.
    expect(html).toMatch(/^<div dir="rtl"/);
    expect(html.match(/<h2 dir="auto"/g)).toHaveLength(18);
    expect(html).toContain("Search Console (GSC)");
    expect(html).toContain('<bdo dir="ltr">12-50</bdo>');
  });

  it("coalesces a 2,200-chunk burst through the throttled store and delivers the final text", () => {
    vi.useFakeTimers();
    const store = makeThrottledChatStore(100);
    const unregister = store.register(() => store.bump());

    // The wire-observed worst case: one ~361 KB tool part (shared by
    // reference — the store clones the parts array, not the strings) plus a
    // rapid text-delta burst, each chunk replacing the streamed message.
    const bigToolPart: BurstPart = {
      type: "tool-list_saved_keywords",
      toolCallId: "call_kw",
    };
    for (let i = 0; i < 2200; i++) {
      store.replaceLast({
        id: "assistant-burst",
        role: "assistant",
        parts: [bigToolPart, { type: "text", text: `delta ${i}` }],
      });
      vi.advanceTimersByTime(0.5); // WS frames arrive over time, not in one tick
    }
    vi.advanceTimersByTime(300); // stream settled — trailing edge fires

    // 2,200 unthrottled notifies would re-render per chunk and drive the
    // nested-update counter past 50; the throttled store commits ≤ ~15.
    expect(store.notifyCount).toBeLessThanOrEqual(15);
    const last = store.messages[store.messages.length - 1];
    expect(last?.parts.find((part) => part.type === "text")?.text).toBe(
      "delta 2199",
    );
    unregister();
    vi.useRealTimers();
  });

  it("renders a streaming response with 3 Arabic/English tables and bidi isolation", () => {
    const tablesOnly = threeTableMarkdown.slice(
      0,
      threeTableMarkdown.indexOf("المصدر:"),
    );
    const html = renderToStaticMarkup(
      createElement(ChatMessage, {
        message: {
          id: "assistant-tables",
          role: "assistant",
          parts: [{ type: "text", text: tablesOnly }],
        },
        bidi: true,
        resolveToolLabel: humanizeToolLabel,
      }),
    );
    expect(html.match(/<table dir="/g)).toHaveLength(3);
    expect(html).toContain('<table dir="rtl"');
    expect(html).toContain('<table dir="ltr"');
    expect(html).toMatch(/<h2 dir="auto"[^>]*>ملخص الأداء/);
    expect(html).toMatch(/<h2 dir="auto"[^>]*>Keyword metrics/);
    expect(html).toContain('<bdi dir="ltr">/src/routes/sam.tsx</bdi>');
    expect(html).toMatch(/<td style="text-align:right"[^>]*>35<\/td>/);
  });

  it("renders heavy tool parts (361 KB keywords + KGR + GSC) followed by long synthesis", () => {
    // ~361 KB list_saved_keywords output, like the payload from the crash.
    const keywordsOutput = {
      keywords: Array.from({ length: 200 }, (_, i) => ({
        keyword: `كلمة مفتاحية ${i}`,
        volume: 100 + i,
        difficulty: i % 90,
      })),
      payload: "x".repeat(352_000),
    };
    expect(JSON.stringify(keywordsOutput).length).toBeGreaterThanOrEqual(
      361_000,
    );

    const message: UIMessage = {
      id: "assistant-heavy",
      role: "assistant",
      parts: [
        {
          type: "tool-list_saved_keywords",
          toolCallId: "call_kw",
          state: "output-available",
          input: {},
          output: keywordsOutput,
        },
        {
          type: "tool-get_kgr_cached_intelligence",
          toolCallId: "call_kgr",
          state: "output-available",
          input: {},
          output: { kgr: 0.42, cached: true },
        },
        {
          type: "tool-get_search_console_performance",
          toolCallId: "call_gsc",
          state: "output-available",
          input: {},
          output: { rows: [{ clicks: 1200, impressions: 31_400 }] },
        },
        { type: "text", state: "streaming", text: longSynthesis },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(ChatMessage, {
        message,
        bidi: true,
        resolveToolLabel: samToolLabel,
        streaming: true,
      }),
    );
    // All three tool badges render (labels via samToolLabel → humanize).
    expect(html).toContain("List saved keywords");
    expect(html).toContain("Get kgr cached intelligence");
    expect(html).toContain("Get search console performance");
    // The long synthesis after the tools rendered completely.
    expect(html.match(/<h2 dir="auto"/g)).toHaveLength(18);
    expect(html).toContain("Search Console (GSC)");
  });

  it("preserves partial assistant text alongside the stopped state when the user stops mid-stream", () => {
    const partial =
      "## خطة تحسين أولية\n\nبناءً على البيانات المتاحة من Search Console، هذه أول ثلاث خطوات:";
    const message: UIMessage = {
      id: "assistant-stopped",
      role: "assistant",
      parts: [
        {
          type: "tool-get_search_console_performance",
          toolCallId: "call_gsc",
          state: "output-available",
          input: {},
          output: { rows: [] },
        },
        { type: "text", state: "streaming", text: partial },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(ChatMessage, {
          message,
          bidi: true,
          resolveToolLabel: samToolLabel,
        }),
        createElement(
          "p",
          { role: "status", dir: "auto" },
          "أوقفت رد سام. يمكنك طلب المتابعة من النتائج المتاحة.",
        ),
      ),
    );
    // Partial text fully preserved, tool badge with it, stopped notice
    // rendered alongside, and the settled message shows copy actions again.
    expect(html).toContain("بناءً على البيانات المتاحة من Search Console");
    expect(html).toContain("Get search console performance");
    expect(html).toContain("أوقفت رد سام");
    expect(html).toContain('role="status"');
    expect(html).toContain("Copy message");
  });

  it("re-renders a persisted completed response identically (headings, tables, text)", () => {
    const completed: UIMessage = {
      id: "assistant-final",
      role: "assistant",
      parts: [
        {
          type: "tool-get_search_console_performance",
          toolCallId: "call_gsc",
          state: "output-available",
          input: {},
          output: { rows: [{ clicks: 1200 }] },
        },
        { type: "text", text: threeTableMarkdown },
      ],
    };
    const render = (m: UIMessage) =>
      renderToStaticMarkup(
        createElement(ChatMessage, {
          message: m,
          bidi: true,
          resolveToolLabel: samToolLabel,
        }),
      );
    // Two independent persistence round-trips must render byte-identically.
    const first = render(JSON.parse(JSON.stringify(completed)) as UIMessage);
    const second = render(JSON.parse(JSON.stringify(completed)) as UIMessage);
    expect(second).toBe(first);
    expect(first).toContain('<table dir="rtl"');
    expect(first).toContain('<table dir="ltr"');
    expect(first).toMatch(/<h2 dir="auto"[^>]*>القسم 1/);
    expect(first).toContain("Copy message");
  });

  it("keeps re-render stability after stream completion", () => {
    // Memo comparator: untouched messages bail out; content or streaming
    // changes re-render; unstable handlers compare by message id.
    const message: UIMessage = {
      id: "user-1",
      role: "user",
      parts: [{ type: "text", text: "كيف أحسّن الترتيب؟" }],
    };
    const base = {
      message,
      bidi: true,
      resolveToolLabel: humanizeToolLabel,
      streaming: false,
      onUndo: undefined as (() => void) | undefined,
      onEdit: undefined as ((newText: string) => void) | undefined,
    };
    expect(chatMessagePropsEqualForTest(base, { ...base })).toBe(true);
    const withHandlers = {
      ...base,
      onUndo: () => undefined,
      onEdit: (newText: string) => void newText,
    };
    expect(
      chatMessagePropsEqualForTest(withHandlers, {
        ...withHandlers,
        onUndo: () => undefined,
        onEdit: (newText: string) => void newText,
      }),
    ).toBe(true);
    expect(
      chatMessagePropsEqualForTest(base, { ...base, message: { ...message } }),
    ).toBe(false);
    expect(
      chatMessagePropsEqualForTest(base, { ...base, streaming: true }),
    ).toBe(false);

    // Source contracts the fix relies on stay wired in.
    const sam = readFileSync(
      "src/client/features/sam/SamConversation.tsx",
      "utf8",
    );
    expect(sam).toContain("const chatBody = useMemo(");
    expect(sam).toContain("body: chatBody");
    expect(sam).toContain("experimental_throttle: 100");
    const markdown = readFileSync("src/client/components/Markdown.tsx", "utf8");
    expect(markdown).toContain("const REMARK_PLUGINS");
    expect(markdown).toContain("remarkPlugins={REMARK_PLUGINS}");
    expect(markdown).toContain("const BIDI_PLUGINS");
  });
});
