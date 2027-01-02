import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import {
  mcpManagerSectionSchema,
  SamMcpManagerPage,
} from "@/client/features/sam/mcp-manager/SamMcpManagerPage";

const mcpManagerSearchSchema = z.object({
  section: mcpManagerSectionSchema.optional(),
  scope: z.enum(["standalone", "project"]).optional(),
  projectId: z.string().optional(),
  connectionId: z.string().optional(),
});

export const Route = createFileRoute("/_app/sam_/mcp")({
  validateSearch: mcpManagerSearchSchema,
  component: StandaloneMcpManagerRoute,
});

function StandaloneMcpManagerRoute() {
  const search = Route.useSearch();
  const navigate = useNavigate();

  const effectiveScope =
    search.scope === "project" && search.projectId
      ? { kind: "project" as const, projectId: search.projectId }
      : { kind: "standalone" as const };

  return (
    <SamMcpManagerPage
      scope={effectiveScope}
      section={search.section ?? "overview"}
      selectedConnectionId={search.connectionId}
      onSectionChange={(next) =>
        void navigate({
          to: "/sam/mcp",
          search: {
            scope: search.scope,
            projectId: search.projectId,
            connectionId: search.connectionId,
            section: next === "overview" ? undefined : next,
          },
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
            replace: true,
          });
        } else {
          void navigate({
            to: "/sam/mcp",
            search: {
              section:
                search.section && search.section !== "overview"
                  ? search.section
                  : undefined,
            },
            replace: true,
          });
        }
      }}
      onSelectConnection={(connectionId) =>
        void navigate({
          to: "/sam/mcp",
          search: {
            section: search.section,
            scope: search.scope,
            projectId: search.projectId,
            connectionId,
          },
          replace: true,
        })
      }
    />
  );
}
