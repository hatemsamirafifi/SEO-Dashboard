import { createServerFn } from "@tanstack/react-start";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";
import {
  discardExternalMcpLegacyQuarantineSchema,
  externalMcpScopedConnectionRefSchema,
  externalMcpScopeInputSchema,
  listExternalMcpActivitySchema,
  promoteExternalMcpLegacyQuarantineSchema,
  rotateExternalMcpCredentialSchema,
  saveScopedExternalMcpConnectionSchema,
  setExternalMcpConnectionEnabledSchema,
  setExternalMcpToolGrantSchema,
  wordPressConnectionRefSchema,
  wordPressReadInspectInputSchema,
} from "@/shared/samExternalMcp";
import {
  disconnectScopedExternalMcpConnection,
  discardScopedExternalMcpLegacyQuarantine,
  getExternalMcpStatusAndConnections,
  listScopedExternalMcpActivity,
  listScopedExternalMcpLegacyQuarantine,
  listScopedExternalMcpTools,
  promoteScopedExternalMcpLegacyQuarantine,
  refreshScopedExternalMcpCatalog,
  revokeScopedExternalMcpCredentials,
  rotateScopedExternalMcpCredential,
  saveScopedExternalMcpConnection,
  setScopedExternalMcpConnectionEnabled,
  setScopedExternalMcpToolGrant,
  testScopedExternalMcpConnection,
} from "@/server/features/sam/mcp/samExternalMcpCapabilitiesHandler";

import {
  getWordPressSiteCapabilities,
  inspectWordPressReadPreview,
  verifyWordPressSiteIdentity,
} from "@/server/features/sam/wordpress/samWordPressCapabilitiesHandler";

export const getExternalMcpStatusAndConnectionsFn = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(externalMcpScopeInputSchema)
  .handler(async ({ data, context }) =>
    getExternalMcpStatusAndConnections(context, data),
  );

export const saveExternalMcpConnectionFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(saveScopedExternalMcpConnectionSchema)
  .handler(async ({ data, context }) =>
    saveScopedExternalMcpConnection(context, data),
  );

export const testExternalMcpConnectionFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(externalMcpScopedConnectionRefSchema)
  .handler(async ({ data, context }) =>
    testScopedExternalMcpConnection(context, data),
  );

export const refreshExternalMcpCatalogFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(externalMcpScopedConnectionRefSchema)
  .handler(async ({ data, context }) =>
    refreshScopedExternalMcpCatalog(context, data),
  );

export const listExternalMcpToolsFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(externalMcpScopedConnectionRefSchema)
  .handler(async ({ data, context }) =>
    listScopedExternalMcpTools(context, data),
  );

export const setExternalMcpToolGrantFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(setExternalMcpToolGrantSchema)
  .handler(async ({ data, context }) =>
    setScopedExternalMcpToolGrant(context, data),
  );

export const setExternalMcpConnectionEnabledFn = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(setExternalMcpConnectionEnabledSchema)
  .handler(async ({ data, context }) =>
    setScopedExternalMcpConnectionEnabled(context, data),
  );

export const rotateExternalMcpCredentialFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(rotateExternalMcpCredentialSchema)
  .handler(async ({ data, context }) =>
    rotateScopedExternalMcpCredential(context, data),
  );

export const revokeExternalMcpCredentialsFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(externalMcpScopedConnectionRefSchema)
  .handler(async ({ data, context }) =>
    revokeScopedExternalMcpCredentials(context, data),
  );

export const disconnectExternalMcpConnectionFn = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(externalMcpScopedConnectionRefSchema)
  .handler(async ({ data, context }) =>
    disconnectScopedExternalMcpConnection(context, data),
  );

export const listExternalMcpActivityFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(listExternalMcpActivitySchema)
  .handler(async ({ data, context }) =>
    listScopedExternalMcpActivity(context, data),
  );

export const listExternalMcpLegacyQuarantineFn = createServerFn({
  method: "GET",
})
  .middleware(requireAuthenticatedContext)
  .handler(async ({ context }) =>
    listScopedExternalMcpLegacyQuarantine(context),
  );

export const promoteExternalMcpLegacyQuarantineFn = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(promoteExternalMcpLegacyQuarantineSchema)
  .handler(async ({ data, context }) =>
    promoteScopedExternalMcpLegacyQuarantine(context, data),
  );

export const discardExternalMcpLegacyQuarantineFn = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(discardExternalMcpLegacyQuarantineSchema)
  .handler(async ({ data, context }) =>
    discardScopedExternalMcpLegacyQuarantine(context, data),
  );

export const getWordPressSiteCapabilitiesFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(wordPressConnectionRefSchema)
  .handler(async ({ data, context }) =>
    getWordPressSiteCapabilities(context, data),
  );

export const verifyWordPressSiteIdentityFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(wordPressConnectionRefSchema)
  .handler(async ({ data, context }) =>
    verifyWordPressSiteIdentity(context, data),
  );

export const inspectWordPressReadPreviewFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(wordPressReadInspectInputSchema)
  .handler(async ({ data, context }) =>
    inspectWordPressReadPreview(context, data),
  );
