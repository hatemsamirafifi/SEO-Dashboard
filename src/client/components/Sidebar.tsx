import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import type { LinkOptions } from "@tanstack/react-router";
import { useEffect, useState, type ComponentType } from "react";
import {
  Bug,
  CircleHelp,
  CreditCard,
  LayoutGrid,
  LogOut,
  MessageCircle,
  Settings,
  User,
  X,
} from "lucide-react";
import {
  getConnectNavGroup,
  getProjectNavGroups,
} from "@/client/navigation/items";
import { ProjectSwitcher } from "@/client/features/projects/ProjectSwitcher";
import { SamSidebarPanel } from "@/client/features/sam/SamSidebarPanel";
import { ThemePreferenceMenuItems } from "@/client/components/ThemePreferenceMenuItems";
import { closeDropdown } from "@/client/lib/dropdown";
import { signOutAndRedirect, useSession } from "@/lib/auth-client";
import { isHostedClientAuthMode } from "@/lib/auth-mode";
import { BILLING_ROUTE } from "@/shared/billing";
import { globalTraceStore } from "@/client/features/tracing/globalTraceStore";

interface SidebarProps {
  projectId: string | null;
  routeProjectId?: string | null;
  onNavigate?: () => void;
  onClose?: () => void;
}

const navItemBaseClass =
  "relative flex items-center gap-2.5 rounded-md px-3 py-1.5 text-sm text-base-content/70";

// Hover uses a lighter tint than the active background (bg-base-300/50) so a
// hovered item next to the active one stays visually distinct instead of
// merging into a single block.
const navItemClass = `${navItemBaseClass} transition-colors hover:bg-base-300/30 hover:text-base-content`;

const navItemActiveProps = {
  // Keep the active tint on hover so the active item does not fall back to the
  // lighter hover background of navItemClass.
  className:
    "bg-base-300/50 hover:bg-base-300/50 font-medium text-base-content",
};

function SidebarNavLink({
  icon: Icon,
  label,
  onNavigate,
  linkProps,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  onNavigate?: () => void;
  linkProps: LinkOptions;
}) {
  return (
    <Link
      onClick={onNavigate}
      activeOptions={{ exact: false, includeSearch: false }}
      {...linkProps}
      className={navItemClass}
      activeProps={navItemActiveProps}
    >
      {({ isActive }: { isActive: boolean }) => (
        <>
          {isActive ? (
            <div className="absolute left-0 top-1 bottom-1 w-[3px] rounded-r-full bg-primary" />
          ) : null}
          <Icon className="h-4 w-4 shrink-0" />
          <span className="truncate">{label}</span>
        </>
      )}
    </Link>
  );
}

export function Sidebar({
  projectId,
  routeProjectId = null,
  onNavigate,
  onClose,
}: SidebarProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const search = location.search as { scope?: string; projectId?: string };
  const onStandaloneSamRoute =
    location.pathname === "/sam" || location.pathname === "/sam/";
  const onStandaloneMcpRoute =
    location.pathname === "/sam/mcp" || location.pathname === "/sam/mcp/";
  const activeMcpScopeProjectId =
    routeProjectId ??
    (onStandaloneMcpRoute && search.scope === "project" && search.projectId
      ? search.projectId
      : null);
  const navGroups = [
    ...(projectId ? getProjectNavGroups(projectId) : []),
    getConnectNavGroup(activeMcpScopeProjectId),
  ];
  const onProjectSamRoute =
    Boolean(routeProjectId) &&
    (location.pathname === `/p/${routeProjectId}/sam` ||
      location.pathname === `/p/${routeProjectId}/sam/`);

  // PostHog-style sidebar tabs: Browse shows the regular nav, Chat shows the
  // project SAM chat history. Only auto-select Chat on a project /sam route —
  // standalone /sam must NEVER hijack the sidebar into a remembered project's
  // chat panel or project-scoped MCP Manager link.
  const [view, setView] = useState<"browse" | "chat">(
    onProjectSamRoute ? "chat" : "browse",
  );
  useEffect(() => {
    setView(onProjectSamRoute ? "chat" : "browse");
  }, [onProjectSamRoute]);

  const openChat = () => {
    setView("chat");
    if (!projectId) return;
    if (!onProjectSamRoute) {
      void navigate({
        to: "/p/$projectId/sam",
        params: { projectId },
        search: {},
      });
      onNavigate?.();
    }
  };

  // Coming back from Chat, land on the dashboard rather than leaving the
  // conversation filling the content panel next to a Browse nav.
  const openBrowse = () => {
    setView("browse");
    if (!projectId || !onProjectSamRoute) return;
    void navigate({ to: "/p/$projectId", params: { projectId } });
    onNavigate?.();
  };

  const showProjectChatPanel =
    view === "chat" && projectId && !onStandaloneSamRoute;

  return (
    <div className="flex h-full w-60 flex-col bg-base-200">
      <div className="flex items-center justify-between px-4 pb-2 pt-3">
        <Link
          to="/"
          onClick={onNavigate}
          className="text-base font-semibold text-base-content"
        >
          OpenSEO
        </Link>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="btn btn-ghost btn-sm btn-circle"
            aria-label="Close sidebar"
          >
            <X className="h-5 w-5" />
          </button>
        ) : null}
      </div>

      <div className="px-3 pb-1">
        <ProjectSwitcher
          activeProjectId={projectId}
          onCloseDrawer={onNavigate}
        />
      </div>

      {projectId ? (
        // Same underline tab idiom as the in-page tab strips (e.g. Domain
        // Overview's Top Keywords / Top Pages).
        <div className="px-3 pb-1">
          <div role="tablist" className="tabs tabs-border w-full">
            <SidebarViewTab
              icon={LayoutGrid}
              label="Browse"
              active={view === "browse"}
              onClick={openBrowse}
            />
            <SidebarViewTab
              icon={MessageCircle}
              label="Chat"
              active={view === "chat"}
              onClick={openChat}
            />
          </div>
        </div>
      ) : null}

      {showProjectChatPanel ? (
        <SamSidebarPanel projectId={projectId} onNavigate={onNavigate} />
      ) : (
        <nav className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {navGroups.map((group) => (
            <div key={group.label} className="mb-1">
              <div className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-base-content/40">
                {group.label}
              </div>
              {group.items.map((item) => {
                const { icon, label, ...linkProps } = item;
                return (
                  <SidebarNavLink
                    key={linkProps.to}
                    icon={icon}
                    label={label}
                    onNavigate={onNavigate}
                    linkProps={linkProps}
                  />
                );
              })}
            </div>
          ))}
        </nav>
      )}

      <SidebarFooter onNavigate={onNavigate} />
    </div>
  );
}

function SidebarViewTab({
  icon: Icon,
  label,
  active,
  onClick,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`tab flex-1 gap-1.5 ${active ? "tab-active" : ""}`}
    >
      <Icon className="size-4" />
      {label}
    </button>
  );
}

function SidebarFooter({ onNavigate }: { onNavigate?: () => void }) {
  const { data: session } = useSession();
  const isHostedMode = isHostedClientAuthMode();
  const email = session?.user?.email;

  const closeMenu = () => {
    closeDropdown();
    onNavigate?.();
  };

  return (
    <div className="shrink-0 border-t border-base-300 px-2 py-2 pb-safe">
      <SidebarNavLink
        icon={CircleHelp}
        label="Help & Community"
        onNavigate={onNavigate}
        linkProps={{ to: "/support" }}
      />

      {email ? (
        <div className="dropdown dropdown-top w-full">
          <button
            type="button"
            tabIndex={0}
            className={`${navItemClass} w-full`}
            aria-label="Open account menu"
          >
            <User className="h-4 w-4 shrink-0" />
            <span className="truncate" data-ph-mask>
              {email}
            </span>
          </button>
          <ul
            tabIndex={0}
            className="dropdown-content z-30 menu mb-1 w-56 rounded-box border border-base-300 bg-base-100 p-2 shadow-lg"
          >
            <li>
              <Link to="/settings" onClick={closeMenu}>
                <Settings className="h-4 w-4" />
                Settings
              </Link>
            </li>
            <li>
              <button
                type="button"
                onClick={() => {
                  closeMenu();
                  globalTraceStore.setPanelOpen(true);
                }}
              >
                <Bug className="h-4 w-4" />
                Debug Trace
              </button>
            </li>
            {isHostedMode ? (
              <li>
                <Link to={BILLING_ROUTE} onClick={closeMenu}>
                  <CreditCard className="h-4 w-4" />
                  Billing
                </Link>
              </li>
            ) : null}
            <ThemePreferenceMenuItems />
            {isHostedMode ? (
              <>
                <li
                  aria-hidden
                  className="pointer-events-none my-1 h-px bg-base-300 p-0"
                />
                <li>
                  <button
                    type="button"
                    className="text-error"
                    onClick={() => signOutAndRedirect()}
                  >
                    <LogOut className="h-4 w-4" />
                    Sign out
                  </button>
                </li>
              </>
            ) : null}
          </ul>
        </div>
      ) : (
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => globalTraceStore.setPanelOpen(true)}
            className={`${navItemClass} w-full text-left`}
            title="Open Debug Trace"
          >
            <Bug className="h-4 w-4 shrink-0 text-primary" />
            <span>Debug Trace</span>
          </button>
          <SidebarNavLink
            icon={Settings}
            label="Settings"
            onNavigate={onNavigate}
            linkProps={{ to: "/settings" }}
          />
        </div>
      )}
    </div>
  );
}
