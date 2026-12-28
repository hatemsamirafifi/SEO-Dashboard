import { queryOptions } from "@tanstack/react-query";
import { queryClient } from "@/client/tanstack-db";
import { listStandaloneSamSessionsFn } from "@/serverFunctions/samStandalone";

export const standaloneSamSessionsQueryOptions = () =>
  queryOptions({
    queryKey: ["samStandaloneSessions"],
    queryFn: () => listStandaloneSamSessionsFn(),
  });

export function invalidateStandaloneSamSessions() {
  void queryClient.invalidateQueries({ queryKey: ["samStandaloneSessions"] });
}
