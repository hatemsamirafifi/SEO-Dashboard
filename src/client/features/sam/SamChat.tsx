import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Suspense, useCallback, useEffect } from "react";
import { Loader2, Plus, Wrench } from "lucide-react";
import { createSamSession } from "@/serverFunctions/sam";
import {
  invalidateSamSessions,
  samSessionsQueryOptions,
} from "@/client/features/sam/samQueries";
import { useSamAccess } from "./useSamAccess";
import { SamAutopilotTab } from "./SamAutopilotTab";
import { SamSetupGate } from "./SamSetupGate";
import {
  SamLanguageSettings,
  useSamLanguageSettings,
} from "./SamLanguageSettings";
import {
  SamExecutionSettingsBar,
  useSamExecutionSettings,
} from "./SamExecutionSettings";
import { SamConversation } from "./SamConversation";
import { SamActionPlansTab } from "./actions/SamActionPlansTab";
import { SamSkillsTab } from "./skills/SamSkillsTab";

/**
 * The SAM route's content: the active conversation, full-width. The chat
 * history list lives in the app sidebar's Chat tab (SamSidebarPanel); this
 * component only auto-selects the most recent session on landing and shows the
 * start-a-chat empty state when the project has none.
 */
export function SamChat({
  projectId,
  activeSessionId,
  activeTab,
}: {
  projectId: string;
  activeSessionId: string | undefined;
  activeTab?: "chat" | "actions" | "autopilot" | "skills";
}) {
  const preferences = useSamLanguageSettings();
  const execution = useSamExecutionSettings();
  const { direction, replyLanguage } = preferences;
  const navigate = useNavigate();
  const access = useSamAccess(projectId);
  const tab = activeTab ?? "chat";
  const setTab = (nextTab: "chat" | "actions" | "autopilot" | "skills") =>
    void navigate({
      to: "/p/$projectId/sam",
      params: { projectId },
      search: (prev) => ({
        ...prev,
        tab: nextTab === "chat" ? undefined : nextTab,
      }),
      replace: true,
    });
  const toggleActiveSkill = (slug: string) => {
    const current = execution.settings.activeSkillSlugs ?? [];
    const next = current.includes(slug)
      ? current.filter((item) => item !== slug)
      : [...current, slug];
    execution.updateSettings({ activeSkillSlugs: next });
  };
  const runSkillInChat = (slug: string) => {
    const current = execution.settings.activeSkillSlugs ?? [];
    if (!current.includes(slug)) {
      execution.updateSettings({ activeSkillSlugs: [...current, slug] });
    }
    setTab("chat");
  };
  const sessionsQuery = useQuery(samSessionsQueryOptions(projectId));
  const sessions = sessionsQuery.data ?? [];

  const goToSession = useCallback(
    (sessionId: string) =>
      void navigate({
        to: "/p/$projectId/sam",
        params: { projectId },
        search: { s: sessionId },
        replace: true,
      }),
    [navigate, projectId],
  );

  const createSession = useMutation({
    mutationFn: () => createSamSession({ data: { projectId } }),
    onSuccess: ({ id }) => {
      invalidateSamSessions(projectId);
      goToSession(id);
    },
  });

  // Default to the most recent session once they load; if none exist, leave the
  // empty state so the user can start one explicitly.
  const firstSessionId = sessions[0]?.id;
  useEffect(() => {
    if (activeSessionId || !firstSessionId) return;
    goToSession(firstSessionId);
  }, [activeSessionId, firstSessionId, goToSession]);

  const tabBar = (
    <div
      dir={direction}
      className="flex flex-col gap-1.5 border-b border-base-300 px-4 py-2"
    >
      <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
        <div className="flex flex-wrap justify-center gap-1">
          {(
            [
              { key: "chat", label: "Chat" },
              { key: "actions", label: "Action Plans" },
              { key: "autopilot", label: "Autopilot" },
              { key: "skills", label: "Skills" },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`btn btn-xs ${tab === item.key ? "btn-primary" : "btn-ghost"}`}
            >
              {item.label}
            </button>
          ))}
          <Link
            to="/p/$projectId/sam/mcp"
            params={{ projectId }}
            search={{}}
            className="btn btn-xs btn-ghost"
          >
            MCP Manager
          </Link>
        </div>
        <SamLanguageSettings {...preferences} />
      </div>
      <SamExecutionSettingsBar
        settings={execution.settings}
        updateSettings={execution.updateSettings}
        arabic={replyLanguage === "ar" || direction === "rtl"}
      />
    </div>
  );

  if (tab === "skills") {
    return (
      <div dir={direction} className="flex h-full flex-col">
        {tabBar}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <SamSkillsTab
            projectId={projectId}
            onRunSkillInChat={runSkillInChat}
            activeSkillSlugs={execution.settings.activeSkillSlugs ?? []}
            onToggleActiveSkill={toggleActiveSkill}
          />
        </div>
      </div>
    );
  }

  if (tab === "actions") {
    return (
      <div dir={direction} className="flex h-full flex-col">
        {tabBar}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <SamActionPlansTab projectId={projectId} />
        </div>
      </div>
    );
  }

  // Autopilot runs deterministic engine reads plus local summary shaping, so
  // it stays available even when the chat provider key is missing.
  if (tab === "autopilot") {
    return (
      <div className="flex h-full flex-col">
        {tabBar}
        <div className="min-h-0 flex-1">
          <SamAutopilotTab projectId={projectId} />
        </div>
      </div>
    );
  }

  // SAM cannot answer a turn without OPENROUTER_API_KEY, so surface setup
  // instructions instead of letting a chat fail mid-stream. Only shown once the
  // check confirms the key is missing (self-hosted) — never as a blocking
  // skeleton while the check is in flight.
  if (access.showSetupGate) {
    return (
      <div className="flex h-full flex-col">
        {tabBar}
        <div className="overflow-auto px-4 py-4 md:px-6 md:py-6">
          <div className="mx-auto max-w-3xl">
            <SamSetupGate
              errorMessage={access.errorMessage}
              isRefetching={access.isRefetching}
              onRetry={access.onRetry}
            />
          </div>
        </div>
      </div>
    );
  }

  if (activeSessionId) {
    return (
      <div className="flex h-full flex-col">
        {tabBar}
        <div className="flex min-h-0 flex-1">
          {/* useAgentChat suspends while it fetches the session's history; this
              boundary keeps that suspension inside the chat panel instead of
              letting it bubble up and swap out the whole shell — which read as
              a full page refresh on every session switch. */}
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center">
                <Loader2 className="size-5 animate-spin text-base-content/40" />
              </div>
            }
          >
            <SamConversation
              key={activeSessionId}
              projectId={projectId}
              sessionId={activeSessionId}
              direction={direction}
              replyLanguage={replyLanguage}
              executionSettings={execution.settings}
            />
          </Suspense>
        </div>
      </div>
    );
  }

  if (sessionsQuery.isLoading) {
    // Sessions are still loading; the auto-select effect will redirect into
    // the most recent one. Show a loader instead of flashing the empty state.
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="size-5 animate-spin text-base-content/40" />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {tabBar}
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Wrench className="size-6" />
        </div>
        <div className="space-y-1">
          <p className="text-lg font-medium">What should we work on?</p>
          <p className="max-w-sm text-sm text-base-content/60">
            SAM is your in-app SEO agent with access to every OpenSEO research
            tool. Start a chat to get going.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm gap-1"
          disabled={createSession.isPending}
          onClick={() => createSession.mutate()}
        >
          {createSession.isPending ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Plus className="size-4" />
          )}
          New chat
        </button>
      </div>
    </div>
  );
}
