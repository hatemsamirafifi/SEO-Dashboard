import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import {
  mcpManagerSectionSchema,
  SamMcpManagerPage,
} from "@/client/features/sam/mcp-manager/SamMcpManagerPage";

const projectMcpManagerSearchSchema = z.object({
  section: mcpManagerSectionSchema.optional(),
  connectionId: z.string().optional(),
});

export const Route = createFileRoute("/_project/p/$projectId/sam_/mcp")({
  validateSearch: projectMcpManagerSearchSchema,
  component: ProjectMcpManagerRoute,
});

function ProjectMcpManagerRoute() {
  const { projectId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate();

  return (
    <SamMcpManagerPage
      scope={{ kind: "project", projectId }}
      section={search.section ?? "overview"}
      selectedConnectionId={search.connectionId}
      onSectionChange={(next) =>
        void navigate({
          to: "/p/$projectId/sam/mcp",
          params: { projectId },
          search: (prev) => ({
            ...prev,
            section: next === "overview" ? undefined : next,
          }),
          replace: true,
        })
      }
      onScopeChange={(nextScope) => {
        if (nextScope.kind === "project") {
          void navigate({
            to: "/p/$projectId/sam/mcp",
            params: { projectId: nextScope.projectId },
            search: {
              section:
                search.section && search.section !== "overview"
                  ? search.section
                  : undefined,
            },
          });
        } else {
          void navigate({
            to: "/sam/mcp",
            search: {
              scope: "standalone",
              section:
                search.section && search.section !== "overview"
                  ? search.section
                  : undefined,
            },
          });
        }
      }}
      onSelectConnection={(connectionId) =>
        void navigate({
          to: "/p/$projectId/sam/mcp",
          params: { projectId },
          search: (prev) => ({ ...prev, connectionId }),
          replace: true,
        })
      }
    />
  );
}
