import {
  createSamBrowserLifecycle,
  deduplicateSamMessages,
} from "./samBrowserLifecycle";
import {
  resolveSamArabicFeedback,
  rewindSamMessages,
  useSamTaskState,
  useSamTerminalReconciliation,
} from "./useSamReconciliation";
import { SamDebugTraceToolbar, SamSuggestions } from "./SamConversationParts";
import { SamResearchProgress } from "./SamResearchProgress";
import { useAgent } from "agents/react";
import type { UIMessage } from "ai";
// Think speaks the same chat protocol as @cloudflare/ai-chat, but its hook
// variant skips the client->server transcript sync Think doesn't support.
import { useAgentChat } from "@cloudflare/think/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChatComposer } from "@/client/features/onboarding/OnboardingChatParts";
import { invalidateSamSessions } from "@/client/features/sam/samQueries";
import { parseTraceFrame } from "@/client/features/sam/samTraceFormat";
import type { TextDirection } from "@/client/components/chat/bidiText";
import type { SamReplyLanguage } from "@/shared/samReplyLanguage";
import type { SamExecutionSettings } from "@/shared/samExecutionProfile";
import type { SamTraceFrame } from "@/shared/samToolTraceTypes";
import {
  ChatMessage,
  type ResolveToolLabel,
} from "@/client/components/chat/ChatMessage";
import { safeSamErrorMessage } from "@/client/features/sam/samErrorFallbacks";

import { samToolLabel } from "@/client/features/sam/samConversationPresets";

const resolveSamToolLabel: ResolveToolLabel = (partType) =>
  samToolLabel(partType);
const showDebugTrace =
  import.meta.env.DEV || import.meta.env.VITE_SAM_DEBUG_TRACE === "1";

export function SamConversation({
  projectId,
  sessionId,
  direction,
  replyLanguage,
  executionSettings,
}: {
  projectId?: string;
  sessionId: string;
  direction: TextDirection;
  replyLanguage: SamReplyLanguage;
  executionSettings?: SamExecutionSettings;
}) {
  // The conversation lives in the SamChatAgent Durable Object, keyed by the
  // session id. The WebSocket is authorized in the Worker (src/server.ts) before
  // it reaches the DO; billing gates come back as normal assistant messages.
  const agent = useAgent({ agent: "sam-chat", name: sessionId });
  // Keep `body` referentially stable across throttled streaming commits.
  const chatBody = useMemo(
    () => ({
      samReplyLanguage: replyLanguage,
      ...(executionSettings ? { samExecutionSettings: executionSettings } : {}),
    }),
    [replyLanguage, executionSettings],
  );
  // Multi-tool turns stream hundreds of WS chunks per assistant message (and a
  // single tool part can carry hundreds of KB). Each chunk replaces the whole
  // message in chat state, so an unthrottled store re-renders the chat tree
  // per chunk — faster than the main thread can commit, which React 19 aborts
  // as "Maximum update depth exceeded". 100ms coalesces chunk bursts to ≤10
  // renders/s; the final message still renders in full when the stream settles.
  const {
    messages,
    sendMessage,
    setMessages: applyChatMessages,
    clearHistory,
    status,
    error,
    isStreaming,
    stop,
  } = useAgentChat({
    agent,
    body: chatBody,
    experimental_throttle: 100,
  });

  // Think's setMessages is a local view update. Deduplicate every write so a
  // late replay or reconnect refresh can never render duplicate messages.
  const setMessages = (
    next: UIMessage[] | ((messages: UIMessage[]) => UIMessage[]),
  ) => {
    applyChatMessages((previous) => {
      const resolved = typeof next === "function" ? next(previous) : next;
      return deduplicateSamMessages(resolved);
    });
  };
  const visibleMessages = useMemo(
    () => deduplicateSamMessages(messages),
    [messages],
  );

  const rawBusy =
    status === "submitted" || status === "streaming" || Boolean(isStreaming);
  const [lifecycle] = useState(createSamBrowserLifecycle);
  const [stopped, setStopped] = useState(false);
  const { taskSnapshot, applyTraceTask, cancelTask, resumeTask } =
    useSamTaskState(sessionId);
  const {
    terminalFailure,
    terminalSettled,
    beginTurnSubmit,
    reconcileIfNeededRef,
  } = useSamTerminalReconciliation({ lifecycle, sessionId, setMessages });
  const isBusy = rawBusy && !terminalSettled;

  useEffect(() => {
    lifecycle.loading(isBusy);
    reconcileIfNeededRef.current();
  }, [isBusy, lifecycle, reconcileIfNeededRef]);

  const sendText = (text: string) => {
    setStopped(false);
    beginTurnSubmit();
    void sendMessage({ text });
  };
  const stopTurn = () => {
    setStopped(true);
    cancelTask();
    void stop();
  };
  const handleResumeTask = () => {
    setStopped(false);
    resumeTask();
  };
  const arabicFeedback = resolveSamArabicFeedback(
    replyLanguage,
    visibleMessages,
  );

  // Debug Trace (Phase DT): conversation-scoped trace frame. Always tracks
  // `sam_trace` WebSocket frames in a ref, but only dispatches React state
  // updates when the trace panel is actually open (throttled to 200ms) to prevent
  // trace broadcasts from competing with message streaming and causing React
  // nested update depth loops.
  const [traceFrame, setTraceFrame] = useState<SamTraceFrame | null>(null);
  const [tracePanelOpen, setTracePanelOpen] = useState(false);
  const traceFrameRef = useRef<SamTraceFrame | null>(null);
  const tracePanelOpenRef = useRef(tracePanelOpen);
  tracePanelOpenRef.current = tracePanelOpen;
  const applyTraceTaskRef = useRef(applyTraceTask);
  applyTraceTaskRef.current = applyTraceTask;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pendingFrame: SamTraceFrame | null = null;
    const flushThrottled = () => {
      timer = null;
      if (
        pendingFrame &&
        pendingFrame === traceFrameRef.current &&
        tracePanelOpenRef.current
      ) {
        setTraceFrame(pendingFrame);
        pendingFrame = null;
      }
    };
    const onMessage = (event: MessageEvent) => {
      if (typeof event.data !== "string") return;
      const parsed = parseTraceFrame(event.data);
      if (!parsed || !lifecycle.accept(parsed)) return;
      traceFrameRef.current = parsed;
      applyTraceTaskRef.current(parsed.task);
      reconcileIfNeededRef.current();
      if (!tracePanelOpenRef.current) return;
      pendingFrame = parsed;
      if (!timer) {
        setTraceFrame(parsed);
        timer = setTimeout(flushThrottled, 200);
      }
    };
    agent.addEventListener("message", onMessage);
    return () => {
      agent.removeEventListener("message", onMessage);
      if (timer) clearTimeout(timer);
    };
  }, [agent, lifecycle, reconcileIfNeededRef]);

  useEffect(() => {
    let active = true;
    fetch(`/agents/sam-chat/${sessionId}/trace`)
      .then(async (res) => {
        if (!res.ok) return null;
        const raw = await res.text();
        return parseTraceFrame(raw);
      })
      .then((data) => {
        if (active && data && lifecycle.accept(data, true)) {
          reconcileIfNeededRef.current();
          const prev = traceFrameRef.current;
          const next =
            !prev || (data.turnId && prev.turnId === data.turnId) ? data : prev;
          traceFrameRef.current = next;
          if (tracePanelOpenRef.current) {
            setTraceFrame(next);
          }
        }
      })
      .catch(() => {
        // Best-effort trace hydration
      });

    const requestSnapshot = () => {
      try {
        agent.send(JSON.stringify({ type: "sam_trace_request" }));
      } catch {
        // Socket may not be open yet
      }
      reconcileIfNeededRef.current();
    };
    const markDisconnected = () => {
      lifecycle.markSocketDisconnected();
    };
    agent.addEventListener("open", requestSnapshot);
    agent.addEventListener("close", markDisconnected);
    requestSnapshot();

    return () => {
      active = false;
      agent.removeEventListener("open", requestSnapshot);
      agent.removeEventListener("close", markDisconnected);
    };
  }, [agent, lifecycle, reconcileIfNeededRef, sessionId]);

  // Rewind the server-side conversation to before `messageId`: the DO aborts
  // any in-flight turn, then deletes the message and everything after it. Sync
  // the local view from the server afterwards rather than slicing locally —
  // an aborted turn may have persisted (or removed) more than we can see, and
  // on Think setMessages is local-only, so this is a pure view update.
  const rewindTo = (messageId: string) =>
    rewindSamMessages({ sessionId, messageId, setMessages });

  const undoFrom = (messageId: string) => void rewindTo(messageId);
  const editAndResend = async (messageId: string, newText: string) => {
    if (await rewindTo(messageId)) sendText(newText);
  };

  // The DO names the session from its first message during the turn, so refresh
  // the side-panel once the turn settles (busy -> idle) to pick up the title.
  const wasBusyRef = useRef(false);
  useEffect(() => {
    if (isBusy) {
      wasBusyRef.current = true;
      return;
    }
    if (wasBusyRef.current) {
      wasBusyRef.current = false;
      if (projectId) invalidateSamSessions(projectId);
    }
  }, [isBusy, projectId]);

  // Pin to the bottom while the user follows along. Decoupled via rAF to prevent
  // layout thrashing during high-frequency assistant streams.
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [messages, status]);

  const lastMessage = visibleMessages[visibleMessages.length - 1];
  const showTyping =
    isBusy &&
    (lastMessage?.role !== "assistant" ||
      !lastMessage.parts.some(
        (part) => part.type === "text" && part.text.trim(),
      ));
  const showSuggestions = visibleMessages.length === 0 && !isBusy;

  return (
    <div dir={direction} className="flex min-w-0 flex-1 flex-col">
      {showDebugTrace ? (
        <SamDebugTraceToolbar
          tracePanelOpen={tracePanelOpen}
          traceFrame={traceFrame}
          isBusy={isBusy}
          onOpen={() => {
            setTracePanelOpen(true);
            if (traceFrameRef.current) setTraceFrame(traceFrameRef.current);
          }}
          onClose={() => setTracePanelOpen(false)}
          onClearFrame={() => {
            traceFrameRef.current = null;
            setTraceFrame(null);
          }}
          onClearHistory={() => clearHistory()}
        />
      ) : null}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
        <div className="mx-auto max-w-2xl space-y-6">
          {visibleMessages.length === 0 ? (
            <div dir="ltr" className="space-y-2 text-sm text-base-content/80">
              <p>
                Hey, I’m SAM — your in-app SEO agent. I can research keywords,
                size up competitors, read your SERPs, backlinks, rank tracking
                and Search Console, and turn it into next steps for this
                project.
              </p>
              <p>Ask me anything, or start with one of these:</p>
            </div>
          ) : null}

          {showSuggestions ? <SamSuggestions onSelect={sendText} /> : null}

          {visibleMessages.map((message, index) => (
            <ChatMessage
              key={message.id}
              message={message}
              bidi
              resolveToolLabel={resolveSamToolLabel}
              streaming={
                isBusy &&
                index === visibleMessages.length - 1 &&
                message.role === "assistant"
              }
              onUndo={
                // Allowed even mid-turn: rewind aborts the in-flight turn
                // server-side, so undo doubles as "stop and take it back".
                message.role === "user" ? () => undoFrom(message.id) : undefined
              }
              onEdit={
                message.role === "user"
                  ? (newText) => void editAndResend(message.id, newText)
                  : undefined
              }
            />
          ))}

          {showTyping ? (
            <div className="flex items-center gap-2 pt-1 text-base-content/40">
              <span className="flex items-center gap-1.5">
                <span className="size-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.3s]" />
                <span className="size-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.15s]" />
                <span className="size-1.5 animate-bounce rounded-full bg-current" />
              </span>
            </div>
          ) : null}

          {stopped && !isBusy ? (
            <p
              role="status"
              dir="auto"
              className="text-sm text-base-content/70"
            >
              {arabicFeedback
                ? "أوقفت رد سام. يمكنك طلب المتابعة من النتائج المتاحة."
                : "You stopped SAM's reply. You can ask it to continue from the available results."}
            </p>
          ) : null}

          {status === "error" ? (
            <p role="alert" dir="auto" className="text-sm text-error">
              {/* The server normalizes provider failures into one curated,
                  secret-free message (auth / data policy / rate limit / …)
                  and delivers it as the terminal error body — at the turn
                  hook AND the stream boundary. safeSamErrorMessage is
                  defense-in-depth: if a raw provider payload ever reaches
                  this seam anyway, it degrades to the generic curated
                  message instead of rendering vendor text. */}
              {safeSamErrorMessage(error?.message)}
            </p>
          ) : null}
          {terminalFailure && status !== "error" ? (
            <p role="alert" dir="auto" className="text-sm text-error">
              {arabicFeedback
                ? "تعذّر إكمال رد سام. حاول مرة أخرى."
                : "SAM could not complete this reply. Please try again."}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex-shrink-0 border-t border-base-300 px-5 py-3">
        <SamResearchProgress
          task={taskSnapshot}
          arabic={arabicFeedback}
          onCancel={stopTurn}
          onResume={handleResumeTask}
        />
        <div className="mx-auto w-full max-w-2xl">
          {isBusy && !stopped ? (
            <button
              type="button"
              className="btn btn-ghost btn-xs mb-1"
              onClick={stopTurn}
            >
              {direction === "rtl" ? "إيقاف الرد" : "Stop response"}
            </button>
          ) : null}
          <ChatComposer
            busy={isBusy}
            onSend={sendText}
            placeholderDirection={direction}
            placeholder={
              direction === "rtl"
                ? "اطلب من سام البحث أو التحليل أو المتابعة…"
                : "Ask SAM to research, analyze, or track anything…"
            }
          />
        </div>
      </div>
    </div>
  );
}
