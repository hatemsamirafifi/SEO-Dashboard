import {
  Bookmark,
  Bot,
  ChartNoAxesColumn,
  ClipboardCheck,
  FileText,
  Globe,
  LayoutDashboard,
  Link2,
  Megaphone,
  MessageSquare,
  Plug,
  Search,
  Sparkles,
  Target,
  TrendingUp,
} from "lucide-react";
import { linkOptions } from "@tanstack/react-router";
import { GoogleGlyphMuted } from "@/client/features/gsc/GoogleGlyph";

const projectNavItems = [
  {
    to: "/p/$projectId" as const,
    label: "Dashboard",
    icon: LayoutDashboard,
    // Without exact matching, the index path is a prefix of every project
    // route and the Dashboard item would render active everywhere.
    activeOptions: { exact: true, includeSearch: false },
  },
  {
    to: "/p/$projectId/keywords" as const,
    label: "Keyword Research",
    icon: Search,
  },
  {
    to: "/p/$projectId/saved" as const,
    label: "Saved Keywords",
    icon: Bookmark,
  },
  {
    to: "/p/$projectId/rank-tracking" as const,
    label: "Rank Tracking",
    icon: TrendingUp,
  },
  {
    to: "/p/$projectId/search-performance" as const,
    label: "GSC Insights",
    icon: GoogleGlyphMuted,
  },
  {
    to: "/p/$projectId/analytics" as const,
    label: "Analytics",
    icon: ChartNoAxesColumn,
  },
  {
    to: "/p/$projectId/google-ads" as const,
    label: "Google Ads",
    icon: Megaphone,
  },
  {
    to: "/p/$projectId/opportunities" as const,
    label: "Opportunities",
    icon: Target,
  },
  {
    to: "/p/$projectId/reports" as const,
    label: "Reports",
    icon: FileText,
  },
  {
    to: "/p/$projectId/domain" as const,
    label: "Domain Overview",
    icon: Globe,
  },
  {
    to: "/p/$projectId/backlinks" as const,
    label: "Backlinks",
    icon: Link2,
  },
  {
    to: "/p/$projectId/audit" as const,
    label: "Site Audit",
    icon: ClipboardCheck,
  },
  {
    to: "/p/$projectId/brand-lookup" as const,
    label: "Brand Lookup",
    icon: Sparkles,
  },
  {
    to: "/p/$projectId/prompt-explorer" as const,
    label: "Prompt Explorer",
    icon: MessageSquare,
  },
] as const;

const aiNavItem = linkOptions({
  to: "/ai" as const,
  label: "AI & MCP",
  icon: Bot,
});

const mcpManagerNavItem = linkOptions({
  to: "/sam/mcp" as const,
  search: { scope: "standalone" as const },
  label: "MCP Manager",
  icon: Plug,
});

export function getConnectNavGroup(scopeProjectId?: string | null) {
  const mcpItem = scopeProjectId
    ? linkOptions({
        to: "/p/$projectId/sam/mcp" as const,
        params: { projectId: scopeProjectId },
        search: {},
        label: "MCP Manager",
        icon: Plug,
      })
    : mcpManagerNavItem;

  return {
    label: "Connect",
    items: [mcpItem, aiNavItem],
  };
}

// Always-visible sidebar group (not project-scoped, unlike the groups below).
export const connectNavGroup = getConnectNavGroup(null);

function getProjectNavItems(projectId: string) {
  return linkOptions(
    projectNavItems.map((item) => ({
      ...item,
      params: { projectId },
      search: {},
    })),
  );
}

// Grouped by scope: "My Site" is the project's own domain (tracked data),
// "Research" is point-at-anything lookup tools.
export function getProjectNavGroups(projectId: string) {
  const all = getProjectNavItems(projectId);
  const byPath = (path: (typeof projectNavItems)[number]["to"]) =>
    all.find((i) => i.to === path)!;

  return [
    {
      label: "Overview",
      items: [byPath("/p/$projectId")],
    },
    {
      label: "Research",
      items: [
        byPath("/p/$projectId/keywords"),
        byPath("/p/$projectId/domain"),
        byPath("/p/$projectId/backlinks"),
        byPath("/p/$projectId/brand-lookup"),
        byPath("/p/$projectId/prompt-explorer"),
      ],
    },
    {
      label: "My Site",
      items: [
        byPath("/p/$projectId/search-performance"),
        byPath("/p/$projectId/analytics"),
        byPath("/p/$projectId/google-ads"),
        byPath("/p/$projectId/opportunities"),
        byPath("/p/$projectId/reports"),
        byPath("/p/$projectId/rank-tracking"),
        byPath("/p/$projectId/saved"),
        byPath("/p/$projectId/audit"),
      ],
    },
  ];
}

export const dataforseoHelpLinkOptions = linkOptions({
  to: "/help/dataforseo-api-key",
});
