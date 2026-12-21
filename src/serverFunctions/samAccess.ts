import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  getOptionalEnvValue,
  isHostedServerAuthMode,
} from "@/server/lib/runtime-env";
import { requireProjectContext } from "@/serverFunctions/middleware";

const OPENROUTER_KEY_MISSING_MESSAGE =
  "OPENROUTER_API_KEY is not set for this deployment yet. Add it to your environment, restart OpenSEO, then confirm here.";

const projectScopedSchema = z.object({ projectId: z.string().min(1) });

type SamAccessStatus = {
  enabled: boolean;
  errorMessage: string | null;
};

export function isSamE2eFixtureMode(): boolean {
  return (
    import.meta.env.MODE === "e2e" &&
    import.meta.env.VITE_E2E_SAM_FIXTURES === "1"
  );
}

export function resolveSamAccessSetupStatus(input: {
  isHosted: boolean;
  isE2eSamFixture: boolean;
  hasOpenRouterKey: boolean;
}): SamAccessStatus {
  if (input.isHosted || input.isE2eSamFixture) {
    return { enabled: true, errorMessage: null };
  }

  return {
    enabled: input.hasOpenRouterKey,
    errorMessage: input.hasOpenRouterKey
      ? null
      : OPENROUTER_KEY_MISSING_MESSAGE,
  };
}

// Gates the in-app AI agent (SAM) on an OpenRouter key being configured, the
// same way backlinks/AI-search gate on their DataForSEO subscriptions. Hosted
// deployments always have the key provisioned, so only self-hosted is checked.
export const getSamAccessSetupStatus = createServerFn({ method: "GET" })
  .middleware(requireProjectContext)
  .validator(projectScopedSchema)
  .handler(async (): Promise<SamAccessStatus> => {
    const isHosted = await isHostedServerAuthMode();
    if (isHosted) {
      return resolveSamAccessSetupStatus({
        isHosted: true,
        isE2eSamFixture: false,
        hasOpenRouterKey: false,
      });
    }

    const isE2eSamFixture = isSamE2eFixtureMode();
    if (isE2eSamFixture) {
      return resolveSamAccessSetupStatus({
        isHosted: false,
        isE2eSamFixture: true,
        hasOpenRouterKey: false,
      });
    }

    const hasOpenRouterKey = Boolean(
      await getOptionalEnvValue("OPENROUTER_API_KEY"),
    );
    return resolveSamAccessSetupStatus({
      isHosted: false,
      isE2eSamFixture: false,
      hasOpenRouterKey,
    });
  });
