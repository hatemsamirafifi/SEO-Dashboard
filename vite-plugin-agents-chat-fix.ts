import { readFile } from "node:fs/promises";
import type { DepOptimizationConfig, Plugin } from "vite";

// Fixes the "Maximum update depth exceeded" crash in SamConversation during
// long/rapid multi-tool streaming turns (agents@0.17.3, useAgentChat).
//
// Mechanism (proven in Chromium): `useAgentChat`'s `experimental_throttle`
// coalesces WS chunks, but every throttled `chatMessages` update still fires
// this unconditional effect in agents/dist/chat/react.js:
//
//   useEffect(() => {
//     const currentToolCallIds = new Set();
//     ...collect ids...
//     setClientToolResults((prev) => { if (prev.size === 0) return prev; ... });
//     ...prune processedToolCalls...
//   }, [chatMessages]);
//
// Calling `setClientToolResults` per chunk — even when the updater returns
// the same Map and no entries are stale — makes React 19 skip the eager
// bailout (the throttled useSyncExternalStore updates commit with non-zero
// lanes) and schedule a DefaultLane render inside isFlushingPassiveEffects.
// `nestedUpdateCount` then climbs past 50 on heavy turns (a 361 KB tool part
// cloned per chunk + 1400 text deltas) and ReactChatState throws.
//
// The patch adds a ref mirror of `clientToolResults` and guards the effect:
// bail out immediately when there is nothing to prune, and only dispatch
// `setClientToolResults` when a tool-call id in the ref is actually missing
// from the current messages. The in-updater `hasStaleEntries` re-check
// stays (concurrency safety), and processedToolCalls pruning is preserved.
//
// Patching lives in this Vite plugin (not in node_modules) because the dev
// container mounts /app/node_modules as a named Docker volume — host-side
// patches to node_modules never reach it, but the config file does.

/** Matches the installed agents React chat hook in every path shape Vite and
 * esbuild address it by (POSIX and Windows separators). */
const AGENTS_CHAT_REACT_PATH = /agents[/\\]dist[/\\]chat[/\\]react\.js$/;

const ANCHOR_MOVED_ERROR =
  "[agents-chat-react-fix] the client tool-results pruning seam in " +
  "agents/dist/chat/react.js no longer matches (written against agents " +
  "0.17.3). Either update the anchors in vite-plugin-agents-chat-fix.ts, or " +
  "remove the patch if upstream fixed the effect — do not ship silently " +
  "unpatched, that reintroduces the streaming update-depth crash.";

// The exact statements from agents 0.17.3's dist/chat/react.js (tab
// indentation included). Verified against the installed file; kept as line
// arrays so the patch and its anchors are diffable at a glance.
const CLIENT_TOOL_RESULTS_STATE =
  "const [clientToolResults, setClientToolResults] = useState(/* @__PURE__ */ new Map());";

const CLIENT_TOOL_RESULTS_REF: readonly string[] = [
  "\tconst clientToolResultsRef = useRef(clientToolResults);",
  "\tclientToolResultsRef.current = clientToolResults;",
];

const ORIGINAL_PRUNE_EFFECT: readonly string[] = [
  "\tuseEffect(() => {",
  "\t\tconst currentToolCallIds = /* @__PURE__ */ new Set();",
  '\t\tfor (const msg of chatMessages) for (const part of msg.parts) if ("toolCallId" in part && part.toolCallId) currentToolCallIds.add(part.toolCallId);',
  "\t\tsetClientToolResults((prev) => {",
  "\t\t\tif (prev.size === 0) return prev;",
  "\t\t\tlet hasStaleEntries = false;",
  "\t\t\tfor (const toolCallId of prev.keys()) if (!currentToolCallIds.has(toolCallId)) {",
  "\t\t\t\thasStaleEntries = true;",
  "\t\t\t\tbreak;",
  "\t\t\t}",
  "\t\t\tif (!hasStaleEntries) return prev;",
  "\t\t\tconst newMap = /* @__PURE__ */ new Map();",
  "\t\t\tfor (const [id, output] of prev) if (currentToolCallIds.has(id)) newMap.set(id, output);",
  "\t\t\treturn newMap;",
  "\t\t});",
  "\t\tfor (const toolCallId of processedToolCalls.current) if (!currentToolCallIds.has(toolCallId)) processedToolCalls.current.delete(toolCallId);",
  "\t}, [chatMessages]);",
];

// Same effect, guarded: idle chats bail out before building the id set, and
// the setState dispatch only happens when a ref key is genuinely stale. The
// updater body is reused verbatim from the original lines so the pruning
// semantics cannot drift from upstream's.
const [
  effectOpen,
  currentIdsDecl,
  currentIdsFill,
  setStateOpen,
  ...updaterAndTail
] = ORIGINAL_PRUNE_EFFECT;

const PATCHED_PRUNE_EFFECT: readonly string[] = [
  effectOpen,
  "\t\tif (clientToolResultsRef.current.size === 0 && processedToolCalls.current.size === 0) return;",
  currentIdsDecl,
  currentIdsFill,
  "\t\tlet hasStaleClientResults = false;",
  "\t\tfor (const toolCallId of clientToolResultsRef.current.keys()) if (!currentToolCallIds.has(toolCallId)) {",
  "\t\t\thasStaleClientResults = true;",
  "\t\t\tbreak;",
  "\t\t}",
  `\t\tif (hasStaleClientResults) ${setStateOpen.replace(/^\t\t/, "")}`,
  ...updaterAndTail,
];

/**
 * Patch agents/dist/chat/react.js source in memory. Idempotent: already
 * patched input (contains `clientToolResultsRef`) returns `patched: false`.
 * Throws when the anchors moved so a changed agents package fails loudly at
 * dev-server/build time instead of silently reintroducing the crash.
 */
export function patchAgentsChatReactSource(code: string): {
  code: string;
  patched: boolean;
} {
  if (code.includes("clientToolResultsRef")) {
    return { code, patched: false };
  }

  const stateAt = code.indexOf(CLIENT_TOOL_RESULTS_STATE);
  if (stateAt === -1) throw new Error(ANCHOR_MOVED_ERROR);
  const refInsertAt = stateAt + CLIENT_TOOL_RESULTS_STATE.length;
  let patched = `${code.slice(0, refInsertAt)}\n${CLIENT_TOOL_RESULTS_REF.join("\n")}${code.slice(refInsertAt)}`;

  const originalEffect = ORIGINAL_PRUNE_EFFECT.join("\n");
  if (!patched.includes(originalEffect)) throw new Error(ANCHOR_MOVED_ERROR);
  patched = patched.replace(originalEffect, PATCHED_PRUNE_EFFECT.join("\n"));

  return { code: patched, patched: true };
}

// Dep pre-bundling reads node_modules from disk with esbuild, bypassing
// Vite's transform pipeline — patch at the onLoad seam instead.
type DepOptimizerPlugin = NonNullable<
  NonNullable<DepOptimizationConfig["esbuildOptions"]>["plugins"]
>[number];

const agentsChatReactFixDepOptimizer: DepOptimizerPlugin = {
  name: "agents-chat-react-fix:optimize-deps",
  setup(build) {
    build.onLoad({ filter: AGENTS_CHAT_REACT_PATH }, async (args) => {
      const raw = await readFile(args.path, "utf8");
      return {
        contents: patchAgentsChatReactSource(raw).code,
        loader: "js",
      };
    });
  },
};

/**
 * Applies `patchAgentsChatReactSource` to `agents/dist/chat/react.js` in
 * every Vite pipeline that can serve it: dep pre-bundling (top-level and
 * per-environment esbuild options — Vitest/other setups resolve only one of
 * them) and the regular transform pipeline (builds, non-optimized requests).
 */
export function agentsChatReactFix(): Plugin {
  return {
    name: "agents-chat-react-fix",
    config() {
      return {
        optimizeDeps: {
          esbuildOptions: {
            plugins: [agentsChatReactFixDepOptimizer],
          },
        },
        environments: {
          client: {
            optimizeDeps: {
              esbuildOptions: {
                plugins: [agentsChatReactFixDepOptimizer],
              },
            },
          },
        },
      };
    },
    transform(code: string, id: string) {
      const path = id.split("?")[0];
      if (!AGENTS_CHAT_REACT_PATH.test(path)) return undefined;
      const result = patchAgentsChatReactSource(code);
      return result.patched ? { code: result.code, map: null } : undefined;
    },
  };
}
