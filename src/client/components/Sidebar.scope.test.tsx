import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Sidebar } from "./Sidebar";

const mocks = vi.hoisted(() => ({
  pathname: "/sam",
  search: {} as Record<string, string>,
}));

vi.mock("@tanstack/react-router", () => ({
  linkOptions: <T,>(options: T) => options,
  Link: ({
    to,
    params,
    search,
    children,
  }: {
    to: string;
    params?: { projectId?: string };
    search?: Record<string, string>;
    children:
      | React.ReactNode
      | ((props: { isActive: boolean }) => React.ReactNode);
  }) => {
    const resolvedPath = to.replace("$projectId", params?.projectId ?? "");
    const qs =
      search && Object.keys(search).length > 0
        ? `?${new URLSearchParams(search).toString()}`
        : "";
    const content =
      typeof children === "function"
        ? children({ isActive: mocks.pathname === resolvedPath })
        : children;
    return <a href={`${resolvedPath}${qs}`}>{content}</a>;
  },
  useLocation: () => ({ pathname: mocks.pathname, search: mocks.search }),
  useNavigate: () => vi.fn(),
}));

vi.mock("@/client/features/projects/ProjectSwitcher", () => ({
  ProjectSwitcher: () => <div data-testid="project-switcher" />,
}));
vi.mock("@/client/features/sam/SamSidebarPanel", () => ({
  SamSidebarPanel: ({ projectId }: { projectId: string }) => (
    <div data-testid="sam-sidebar-panel">
      <a href={`/p/${projectId}/sam/mcp`}>MCP Manager</a>
    </div>
  ),
}));
vi.mock("@/client/components/ThemePreferenceMenuItems", () => ({
  ThemePreferenceMenuItems: () => null,
}));
vi.mock("@/lib/auth-client", () => ({
  signOutAndRedirect: vi.fn(),
  useSession: () => ({ data: null }),
}));
vi.mock("@/lib/auth-mode", () => ({
  isHostedClientAuthMode: () => false,
}));

describe("Sidebar MCP Manager & SAM scope consistency (P3.2-T01)", () => {
  beforeEach(() => {
    mocks.pathname = "/sam";
    mocks.search = {};
  });

  it("keeps standalone /sam on Browse nav and links MCP Manager to standalone scope", () => {
    mocks.pathname = "/sam";
    const html = renderToStaticMarkup(
      <Sidebar projectId="last-project-id" routeProjectId={null} />,
    );
    expect(html).not.toContain('data-testid="sam-sidebar-panel"');
    expect(html).toContain('href="/sam/mcp?scope=standalone"');
    expect(html).not.toContain('href="/p/last-project-id/sam/mcp"');
  });

  it("keeps standalone /sam/mcp pointing to standalone scope even with remembered project", () => {
    mocks.pathname = "/sam/mcp";
    mocks.search = { scope: "standalone" };
    const html = renderToStaticMarkup(
      <Sidebar projectId="last-project-id" routeProjectId={null} />,
    );
    expect(html).not.toContain('data-testid="sam-sidebar-panel"');
    expect(html).toContain('href="/sam/mcp?scope=standalone"');
    expect(html).not.toContain('href="/p/last-project-id/sam/mcp"');
  });

  it("preserves explicit query-param project scope on /sam/mcp bookmarks", () => {
    mocks.pathname = "/sam/mcp";
    mocks.search = { scope: "project", projectId: "bookmarked-proj" };
    const html = renderToStaticMarkup(
      <Sidebar projectId="last-project-id" routeProjectId={null} />,
    );
    expect(html).toContain('href="/p/bookmarked-proj/sam/mcp"');
    expect(html).not.toContain('href="/sam/mcp?scope=standalone"');
  });

  it("renders SamSidebarPanel and project MCP link on /p/$projectId/sam", () => {
    mocks.pathname = "/p/proj-123/sam";
    const html = renderToStaticMarkup(
      <Sidebar projectId="proj-123" routeProjectId="proj-123" />,
    );
    expect(html).toContain('data-testid="sam-sidebar-panel"');
    expect(html).toContain('href="/p/proj-123/sam/mcp"');
    expect(html).not.toContain('href="/sam/mcp?scope=standalone"');
  });

  it("keeps Connect -> MCP Manager project-scoped on /p/$projectId/sam/mcp and /p/$projectId/settings", () => {
    for (const path of ["/p/proj-456/sam/mcp", "/p/proj-456/settings"]) {
      mocks.pathname = path;
      const html = renderToStaticMarkup(
        <Sidebar projectId="proj-456" routeProjectId="proj-456" />,
      );
      expect(html).not.toContain('data-testid="sam-sidebar-panel"');
      expect(html).toContain('href="/p/proj-456/sam/mcp"');
      expect(html).not.toContain('href="/sam/mcp?scope=standalone"');
    }
  });

  it("keeps global /settings MCP Manager link on standalone scope", () => {
    mocks.pathname = "/settings";
    const html = renderToStaticMarkup(
      <Sidebar projectId="last-project-id" routeProjectId={null} />,
    );
    expect(html).toContain('href="/sam/mcp?scope=standalone"');
    expect(html).not.toContain('href="/p/last-project-id/sam/mcp"');
  });
});
