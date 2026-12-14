import { useQuery } from "@tanstack/react-query";
import { getProjects } from "@/serverFunctions/projects";
import type { ProjectSummary } from "./types";

/** The project's summary & default market, or undefined until the projects query resolves. */
export function useProjectMarket(
  projectId: string,
): ProjectSummary | undefined {
  const projectsQuery = useQuery({
    queryKey: ["projects"],
    queryFn: () => getProjects(),
  });

  return projectsQuery.data?.find((project) => project.id === projectId);
}
