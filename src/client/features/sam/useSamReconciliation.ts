import { useEffect, useRef, useState } from "react";
import type { UIMessage } from "ai";
import {
  samTaskPublicSnapshotSchema,
  type SamTaskPublicSnapshot,
} from "@/shared/samTaskState";
import type { SamReplyLanguage } from "@/shared/samReplyLanguage";
import type { createSamBrowserLifecycle } from "./samBrowserLifecycle";

type SamBrowserLifecycle = ReturnType<typeof createSamBrowserLifecycle>;
type SetSamMessages = (
  next: UIMessage[] | ((messages: UIMessage[]) => UIMessage[]),
) => void;

export async function rewindSamMessages({
  sessionId,
  messageId,
  setMessages,
}: {
  sessionId: string;
  messageId: string;
  setMessages: SetSamMessages;
}): Promise<boolean> {
  const response = await fetch(`/agents/sam-chat/${sessionId}/rewind`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messageId }),
  });
  if (!response.ok) return false;
  const fresh = await fetch(`/agents/sam-chat/${sessionId}/get-messages`).then(
    (res) => (res.ok ? res.json() : null),
  );
  if (Array.isArray(fresh)) setMessages(fresh);
  return true;
}

export function resolveSamArabicFeedback(
  replyLanguage: SamReplyLanguage,
  messages: readonly UIMessage[],
): boolean {
  if (replyLanguage === "ar") return true;
  if (replyLanguage !== "auto") return false;
  const latestUserText = messages
    .findLast((message) => message.role === "user")
    ?.parts.find((part) => part.type === "text")?.text;
  return /\p{Script=Arabic}/u.test(latestUserText ?? "");
}

function isPersistedMessageList(value: unknown): value is UIMessage[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        typeof item === "object" &&
        item !== null &&
        "id" in item &&
        typeof item.id === "string" &&
        "role" in item &&
        typeof item.role === "string" &&
        "parts" in item &&
        Array.isArray(item.parts),
    )
  );
}

export function useSamTerminalReconciliation({
  lifecycle,
  sessionId,
  setMessages,
}: {
  lifecycle: SamBrowserLifecycle;
  sessionId: string;
  setMessages: SetSamMessages;
}) {
  const [terminalFailure, setTerminalFailure] = useState(false);
  const [terminalSettled, setTerminalSettled] = useState(false);
  const reconcilingRef = useRef(false);

  const syncLifecycleFlags = () => {
    const failed = lifecycle.snapshot().terminalState === "failed";
    const settled = !reconcilingRef.current && lifecycle.isTerminalSettled();
    setTerminalFailure((previous) => (previous === failed ? previous : failed));
    setTerminalSettled((previous) =>
      previous === settled ? previous : settled,
    );
  };

  const reconcilePersistedMessages = async () => {
    if (reconcilingRef.current) return;
    reconcilingRef.current = true;
    try {
      const response = await fetch(
        `/agents/sam-chat/${sessionId}/get-messages`,
      );
      if (!response.ok) return;
      const fresh: unknown = await response.json();
      if (isPersistedMessageList(fresh)) setMessages(fresh);
    } catch {
      // Best-effort reconciliation; streamed state remains authoritative.
    } finally {
      reconcilingRef.current = false;
      lifecycle.markReconciled();
      syncLifecycleFlags();
    }
  };

  const reconcileIfNeeded = () => {
    syncLifecycleFlags();
    if (lifecycle.needsReconciliation()) void reconcilePersistedMessages();
  };
  const reconcileIfNeededRef = useRef(reconcileIfNeeded);
  reconcileIfNeededRef.current = reconcileIfNeeded;

  return {
    terminalFailure,
    terminalSettled,
    beginTurnSubmit: () => {
      lifecycle.beginSubmit();
      setTerminalFailure(false);
      setTerminalSettled(false);
    },
    reconcileIfNeededRef,
  };
}

export function useSamTaskState(sessionId: string) {
  const [taskSnapshot, setTaskSnapshot] =
    useState<SamTaskPublicSnapshot | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`/agents/sam-chat/${sessionId}/task`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active) return;
        const parsed = samTaskPublicSnapshotSchema.safeParse(data);
        if (parsed.success) setTaskSnapshot(parsed.data);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [sessionId]);

  const applyTraceTask = (rawTask: unknown) => {
    if (!rawTask) return;
    const parsed = samTaskPublicSnapshotSchema.safeParse(rawTask);
    if (parsed.success) setTaskSnapshot(parsed.data);
  };

  const cancelTask = () => {
    void fetch(`/agents/sam-chat/${sessionId}/task/cancel`, {
      method: "POST",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const parsed = samTaskPublicSnapshotSchema.safeParse(data);
        if (parsed.success) setTaskSnapshot(parsed.data);
      })
      .catch(() => undefined);
  };

  const resumeTask = () => {
    void fetch(`/agents/sam-chat/${sessionId}/task/resume`, {
      method: "POST",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        const taskRaw =
          data && typeof data === "object" && "task" in data
            ? (data as { task?: unknown }).task
            : undefined;
        const parsed = samTaskPublicSnapshotSchema.safeParse(taskRaw);
        if (parsed.success) setTaskSnapshot(parsed.data);
      })
      .catch(() => undefined);
  };

  return { taskSnapshot, applyTraceTask, cancelTask, resumeTask };
}
