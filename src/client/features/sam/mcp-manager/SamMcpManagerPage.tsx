import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Activity,
  CheckSquare,
  Globe,
  LayoutDashboard,
  Lock,
  Plug,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  ShieldOff,
  Wrench,
} from "lucide-react";
import { z } from "zod";
import {
  SamLanguageSettings,
  useSamLanguageSettings,
} from "@/client/features/sam/SamLanguageSettings";
import { getProjects } from "@/serverFunctions/projects";
import {
  getExternalMcpStatusAndConnectionsFn,
  listScopeExternalMcpToolsFn,
  listScopeWordPressProposalsFn,
} from "@/serverFunctions/samCapabilities";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import { McpActivitySection } from "./McpActivitySection";
import { McpApprovalsSection } from "./McpApprovalsSection";
import { McpOverviewSection } from "./McpOverviewSection";
import { McpPermissionsSection } from "./McpPermissionsSection";
import { McpSecuritySection } from "./McpSecuritySection";
import { McpServersSection } from "./McpServersSection";
import { McpSettingsSection } from "./McpSettingsSection";
import { McpToolsSection } from "./McpToolsSection";

export const mcpManagerSectionSchema = z.enum([
  "overview",
  "servers",
  "tools",
  "permissions",
  "approvals",
  "activity",
  "security",
  "settings",
]);
export type McpManagerSection = z.infer<typeof mcpManagerSectionSchema>;

const SECTIONS: ReadonlyArray<{
  key: McpManagerSection;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { key: "overview", label: "Overview", icon: LayoutDashboard },
  { key: "servers", label: "Servers", icon: Server },
  { key: "tools", label: "Tools", icon: Wrench },
  { key: "permissions", label: "Permissions", icon: Lock },
  { key: "approvals", label: "Approvals", icon: CheckSquare },
  { key: "activity", label: "Activity", icon: Activity },
  { key: "security", label: "Security", icon: Shield },
  { key: "settings", label: "Settings", icon: Settings },
];

export function SamMcpManagerPage({
  scope,
  section,
  selectedConnectionId,
  onSectionChange,
  onScopeChange,
  onSelectConnection,
}: {
  scope: ExternalMcpScopeInput;
  section: McpManagerSection;
  selectedConnectionId?: string;
  onSectionChange: (next: McpManagerSection) => void;
  onScopeChange: (next: ExternalMcpScopeInput) => void;
  onSelectConnection: (id: string | undefined) => void;
}) {
  const preferences = useSamLanguageSettings();
  const scopeKey = externalMcpScopeQueryKey(scope);

  const projectsQuery = useQuery({
    queryKey: ["projects"],
    queryFn: () => getProjects(),
  });
  const statusQuery = useQuery({
    queryKey: scopeKey,
    queryFn: () => getExternalMcpStatusAndConnectionsFn({ data: scope }),
  });
  const toolsQuery = useQuery({
    queryKey: [...scopeKey, "scope-tools"],
    queryFn: () => listScopeExternalMcpToolsFn({ data: scope }),
  });
  const proposalsQuery = useQuery({
    queryKey: [...scopeKey, "scope-proposals", "pending"],
    queryFn: () =>
      listScopeWordPressProposalsFn({
        data: { scope, status: "pending", limit: 50 },
      }),
  });

  const payload = statusQuery.data?.ok ? statusQuery.data : null;
  const connections = payload?.connections ?? [];
  const egressEnabled = payload?.egressPolicy.enabled ?? false;
  const egressMode = payload?.egressPolicy.mode ?? "disabled";
  const canManageQuarantine = payload?.canManageQuarantine ?? false;
  const tools = toolsQuery.data?.ok ? toolsQuery.data.tools : [];
  const grantedToolCount = tools.filter(
    (t) =>
      t.grantMatchesSchema &&
      (t.grantEffect === "allow_read" ||
        t.grantEffect === "allow_write_with_approval"),
  ).length;
  const pendingApprovalCount = proposalsQuery.data?.ok
    ? proposalsQuery.data.proposals.length
    : 0;
  const projects = projectsQuery.data ?? [];

  return (
    <div
      dir={preferences.direction}
      className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col gap-4 overflow-y-auto p-4 md:p-6"
    >
      <header className="space-y-3 border-b border-base-300 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Plug className="size-5 text-primary" />
            <div>
              <h1 className="text-lg font-semibold">
                Universal MCP Management Center
              </h1>
              <p className="text-xs text-base-content/60">
                Manage connected MCP servers, WordPress Companion sites, tools,
                policies, approvals, and audit activity.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`badge badge-sm gap-1 ${
                egressEnabled ? "badge-success" : "badge-warning"
              }`}
            >
              {egressEnabled ? (
                <ShieldCheck className="size-3.5" />
              ) : (
                <ShieldOff className="size-3.5" />
              )}
              {egressEnabled ? `Gateway: ${egressMode}` : "Gateway disabled"}
            </span>
            <SamLanguageSettings {...preferences} />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="mcp-manager-scope"
              className="flex items-center gap-1 font-medium"
            >
              <Globe className="size-3.5 text-base-content/60" />
              Scope
            </label>
            <select
              id="mcp-manager-scope"
              className="select select-xs select-bordered"
              value={
                scope.kind === "project" ? scope.projectId : "__standalone"
              }
              onChange={(e) => {
                const value = e.target.value;
                if (value === "__standalone") {
                  onScopeChange({ kind: "standalone" });
                } else {
                  onScopeChange({ kind: "project", projectId: value });
                }
              }}
            >
              <option value="__standalone">Standalone SAM</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  Project: {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {scope.kind === "project" ? (
              <Link
                to="/p/$projectId/sam"
                params={{ projectId: scope.projectId }}
                search={{}}
                className="btn btn-ghost btn-xs"
              >
                Back to SAM Chat
              </Link>
            ) : (
              <Link to="/sam" search={{}} className="btn btn-ghost btn-xs">
                Back to Standalone SAM
              </Link>
            )}
          </div>
        </div>

        {!egressEnabled ? (
          <div role="status" className="alert alert-warning py-2 text-xs">
            <span>
              Outbound external MCP execution is currently{" "}
              <strong>disabled</strong> (mode: <code>{egressMode}</code>).
              Connections remain staged safely; live probes, catalog discovery,
              and draft writes stay blocked until egress enforcement is enabled.
            </span>
          </div>
        ) : null}

        {statusQuery.data?.ok === false ? (
          <div role="alert" className="alert alert-error py-2 text-xs">
            <span>{statusQuery.data.error}</span>
          </div>
        ) : null}

        <nav aria-label="MCP Manager sections" className="flex flex-wrap gap-1">
          {SECTIONS.map((item) => {
            const Icon = item.icon;
            const active = section === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onSectionChange(item.key)}
                className={`btn btn-xs gap-1 ${
                  active ? "btn-primary" : "btn-ghost"
                }`}
              >
                <Icon className="size-3.5" />
                {item.label}
                {item.key === "approvals" && pendingApprovalCount > 0 ? (
                  <span className="badge badge-xs badge-warning">
                    {pendingApprovalCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="min-h-0 flex-1 pb-8">
        {section === "overview" ? (
          <McpOverviewSection
            connections={connections}
            egressEnabled={egressEnabled}
            egressMode={egressMode}
            toolCount={tools.length}
            grantedToolCount={grantedToolCount}
            pendingApprovalCount={pendingApprovalCount}
            isLoading={statusQuery.isLoading}
            onNavigateSection={onSectionChange}
            onInspectServer={(id) => {
              onSelectConnection(id);
              onSectionChange("servers");
            }}
          />
        ) : section === "servers" ? (
          <McpServersSection
            scope={scope}
            connections={connections}
            egressEnabled={egressEnabled}
            selectedConnectionId={selectedConnectionId}
            onSelectConnection={onSelectConnection}
          />
        ) : section === "tools" ? (
          <McpToolsSection
            scope={scope}
            connections={connections}
            tools={tools}
            egressEnabled={egressEnabled}
            isLoading={toolsQuery.isLoading}
          />
        ) : section === "permissions" ? (
          <McpPermissionsSection
            scope={scope}
            connections={connections}
            egressEnabled={egressEnabled}
            egressMode={egressMode}
          />
        ) : section === "approvals" ? (
          <McpApprovalsSection
            scope={scope}
            connections={connections}
            egressEnabled={egressEnabled}
          />
        ) : section === "activity" ? (
          <McpActivitySection scope={scope} connections={connections} />
        ) : section === "security" ? (
          <McpSecuritySection
            scope={scope}
            egressEnabled={egressEnabled}
            egressMode={egressMode}
            canManageQuarantine={canManageQuarantine}
          />
        ) : (
          <McpSettingsSection scope={scope} connections={connections} />
        )}
      </main>
    </div>
  );
}
