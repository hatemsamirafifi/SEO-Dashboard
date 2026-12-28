import { resolveUserContextFromHeaders } from "@/middleware/ensure-user/resolve";
import { ProjectRepository } from "@/server/features/projects/repositories/ProjectRepository";
import { SamSessionRepository } from "@/server/features/sam/SamSessionRepository";
import {
  getStandaloneSamSession,
  STANDALONE_SESSION_ID_PREFIX,
} from "@/server/features/sam/samStandaloneSessionStore";
import { getOrCreateOrganizationCustomer } from "@/server/billing/subscription";
import { isHostedServerAuthMode } from "@/server/lib/runtime-env";

/**
 * Authorize a SAM agent connection in the Worker before it reaches the Durable
 * Object. Supports both project-bound sessions (canonical project-access check)
 * and project-independent standalone research sessions (strict org + user KV
 * ownership check with zero project requirement).
 */
export async function authorizeSamChat(
  request: Request,
  sessionId: string,
  env: Env,
): Promise<Response | undefined> {
  let context;
  try {
    context = await resolveUserContextFromHeaders(request.headers);
  } catch {
    return new Response("Unauthorized", { status: 401 });
  }
  if (sessionId.startsWith(STANDALONE_SESSION_ID_PREFIX)) {
    const standalone = await getStandaloneSamSession({
      organizationId: context.organizationId,
      userId: context.userId,
      sessionId,
      env,
    });
    if (
      !standalone ||
      standalone.organizationId !== context.organizationId ||
      standalone.userId !== context.userId
    ) {
      return new Response("Forbidden", { status: 403 });
    }
  } else {
    const session = await SamSessionRepository.getActiveSession(
      sessionId,
      context.userId,
    );
    const project = session
      ? await ProjectRepository.getProjectForOrganization(
          session.projectId,
          context.organizationId,
        )
      : null;
    if (!session || !project) {
      return new Response("Forbidden", { status: 403 });
    }
  }
  if (await isHostedServerAuthMode()) {
    await getOrCreateOrganizationCustomer(context);
  }
  return undefined;
}
