import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SamSkillsTab } from "./SamSkillsTab";

vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQuery: () => ({ data: [], isLoading: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock("@/serverFunctions/samSkills", () => ({
  deleteSamSkillFn: vi.fn(),
  duplicateSamSkillFn: vi.fn(),
  exportSamSkillFn: vi.fn(),
  importSamSkillFn: vi.fn(),
  listSamSkillsFn: vi.fn(),
  saveSamSkillFn: vi.fn(),
  toggleSamSkillFn: vi.fn(),
}));

vi.mock("../mcp-manager/SamExternalMcpSummaryCard", () => ({
  SamExternalMcpSummaryCard: ({
    scope,
  }: {
    scope: { kind: "standalone" } | { kind: "project"; projectId: string };
  }) => (
    <div
      data-testid="mcp-summary-card"
      data-scope={scope.kind === "project" ? scope.projectId : "standalone"}
    />
  ),
}));

describe("SamSkillsTab copy & scope consistency (P3.2-T01)", () => {
  it("renders SKILL.md inside a code element without literal markdown backticks", () => {
    const html = renderToStaticMarkup(
      <SamSkillsTab
        onRunSkillInChat={vi.fn()}
        activeSkillSlugs={[]}
        onToggleActiveSkill={vi.fn()}
      />,
    );
    expect(html).toContain("<code");
    expect(html).toContain(">SKILL.md</code>");
    expect(html).not.toContain("`SKILL.md`");
    expect(html).toContain('data-scope="standalone"');
  });

  it("passes project scope to the MCP summary card when rendered inside a project", () => {
    const html = renderToStaticMarkup(
      <SamSkillsTab
        projectId="proj-789"
        onRunSkillInChat={vi.fn()}
        activeSkillSlugs={[]}
        onToggleActiveSkill={vi.fn()}
      />,
    );
    expect(html).toContain('data-scope="proj-789"');
  });
});
