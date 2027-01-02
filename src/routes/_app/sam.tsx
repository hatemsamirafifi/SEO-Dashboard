import { Suspense, useCallback, useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Globe, Loader2, Plus, Wrench } from "lucide-react";
import { z } from "zod";
import { SamConversation } from "@/client/features/sam/SamConversation";
import {
  SamLanguageSettings,
  useSamLanguageSettings,
} from "@/client/features/sam/SamLanguageSettings";
import {
  SamExecutionSettingsBar,
  useSamExecutionSettings,
} from "@/client/features/sam/SamExecutionSettings";
import { SamSkillsTab } from "@/client/features/sam/skills/SamSkillsTab";
import {
  invalidateStandaloneSamSessions,
  standaloneSamSessionsQueryOptions,
} from "@/client/features/sam/samStandaloneQueries";
import { createStandaloneSamSessionFn } from "@/serverFunctions/samStandalone";

const standaloneSamSearchSchema = z.object({
  s: z.string().optional(),
  tab: z.enum(["chat", "skills"]).optional(),
});

export const Route = createFileRoute("/_app/sam")({
  validateSearch: standaloneSamSearchSchema,
  component: StandaloneSamRoute,
});

function StandaloneSamRoute() {
  const { s, tab } = Route.useSearch();
  const navigate = useNavigate();
  const preferences = useSamLanguageSettings();
  const execution = useSamExecutionSettings();
  const { direction, replyLanguage } = preferences;
  const activeTab = tab ?? "chat";
  const sessionsQuery = useQuery(standaloneSamSessionsQueryOptions());
  const sessions = sessionsQuery.data ?? [];
  const [targetWebsite, setTargetWebsite] = useState("");

  const goToSession = useCallback(
    (sessionId: string, nextTab?: "chat" | "skills") => {
      void navigate({
        to: "/sam",
        search: {
          s: sessionId,
          ...(nextTab && nextTab !== "chat" ? { tab: nextTab } : {}),
        },
        replace: true,
      });
    },
    [navigate],
  );

  const setActiveTab = (nextTab: "chat" | "skills") => {
    void navigate({
      to: "/sam",
      search: (prev) => ({
        ...prev,
        tab: nextTab === "chat" ? undefined : nextTab,
      }),
      replace: true,
    });
  };

  const createSession = useMutation({
    mutationFn: () =>
      createStandaloneSamSessionFn({
        data: { targetWebsite: targetWebsite.trim() || null },
      }),
    onSuccess: (session) => {
      invalidateStandaloneSamSessions();
      setTargetWebsite("");
      goToSession(session.id, "chat");
    },
  });

  const firstSessionId = sessions[0]?.id;
  useEffect(() => {
    if (s || !firstSessionId) return;
    goToSession(firstSessionId);
  }, [s, firstSessionId, goToSession]);

  const activeSessionId = s ?? firstSessionId ?? null;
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
    setActiveTab("chat");
  };

  return (
    <div
      dir={direction}
      className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col gap-3 p-4"
    >
      <header className="flex flex-col gap-2 border-b border-base-300 pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Globe className="size-5 text-primary" />
            <h1 className="text-lg font-semibold">Standalone Web Research</h1>
          </div>
          <SamLanguageSettings {...preferences} />
        </div>
        <p className="text-xs text-base-content/60">
          Research any public website with free open-web tools — no project or
          Search Console connection required.
        </p>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            createSession.mutate();
          }}
        >
          <input
            aria-label="Target website"
            className="input input-bordered input-sm min-w-0 flex-1"
            placeholder="https://example.com (optional)"
            value={targetWebsite}
            onChange={(event) => setTargetWebsite(event.target.value)}
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm gap-1"
            disabled={createSession.isPending}
          >
            {createSession.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Plus className="size-4" />
            )}
            New Standalone Chat
          </button>
        </form>
        {createSession.isError ? (
          <p className="text-xs text-error">
            Could not start a standalone research session. Try again.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1">
            {(
              [
                { key: "chat", label: "Chat" },
                { key: "skills", label: "Skills" },
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`btn btn-xs ${activeTab === item.key ? "btn-primary" : "btn-ghost"}`}
              >
                {item.label}
              </button>
            ))}
            <Link
              to="/sam/mcp"
              search={{ scope: "standalone" }}
              className="btn btn-xs btn-ghost"
            >
              MCP Manager
            </Link>
          </div>
          <SamExecutionSettingsBar
            settings={execution.settings}
            updateSettings={execution.updateSettings}
            arabic={replyLanguage === "ar" || direction === "rtl"}
          />
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
        <aside className="flex max-h-48 w-full shrink-0 flex-col gap-1 overflow-y-auto rounded-box border border-base-300 p-2 md:max-h-none md:w-64">
          <p className="px-1 text-xs font-medium uppercase tracking-wide text-base-content/60">
            Sessions
          </p>
          {sessionsQuery.isLoading ? (
            <div className="flex items-center gap-2 p-2 text-xs text-base-content/60">
              <Loader2 className="size-3.5 animate-spin" />
              Loading sessions…
            </div>
          ) : sessions.length === 0 ? (
            <p className="p-2 text-xs text-base-content/60">
              No standalone sessions yet. Start one above.
            </p>
          ) : (
            sessions.map((session) => (
              <button
                key={session.id}
                type="button"
                onClick={() => goToSession(session.id, activeTab)}
                className={`btn btn-ghost btn-sm h-auto flex-col items-start gap-0.5 px-2 py-1.5 text-left ${
                  activeSessionId === session.id ? "btn-active" : ""
                }`}
              >
                <span className="w-full truncate text-xs font-medium">
                  {session.title}
                </span>
                {session.targetWebsite ? (
                  <span className="w-full truncate text-[11px] text-base-content/60">
                    {session.targetWebsite}
                  </span>
                ) : null}
              </button>
            ))
          )}
        </aside>

        <section className="flex min-h-0 min-w-0 flex-1 flex-col rounded-box border border-base-300">
          {activeTab === "skills" ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <SamSkillsTab
                onRunSkillInChat={runSkillInChat}
                activeSkillSlugs={execution.settings.activeSkillSlugs ?? []}
                onToggleActiveSkill={toggleActiveSkill}
              />
            </div>
          ) : activeSessionId ? (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-6">
                  <Loader2 className="size-5 animate-spin text-base-content/40" />
                </div>
              }
            >
              <SamConversation
                key={activeSessionId}
                sessionId={activeSessionId}
                direction={direction}
                replyLanguage={replyLanguage}
                executionSettings={execution.settings}
              />
            </Suspense>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <div className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
                <Wrench className="size-6" />
              </div>
              <p className="text-sm font-medium">Standalone Web Research</p>
              <p className="max-w-sm text-xs text-base-content/60">
                Start a standalone chat to inspect any public website, search
                the open web, and extract keyword ideas without a project.
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
