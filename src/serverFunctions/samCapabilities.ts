import { createServerFn } from "@tanstack/react-start";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";
import {
  deleteExternalMcpConnectionSchema,
  discardExternalMcpLegacyQuarantineSchema,
  externalMcpScopedConnectionRefSchema,
  externalMcpScopeInputSchema,
  importExternalMcpJsonSchema,
  listExternalMcpActivitySchema,
  listScopeExternalMcpActivitySchema,
  listScopeWordPressProposalsSchema,
  promoteExternalMcpLegacyQuarantineSchema,
  rotateExternalMcpCredentialSchema,
  saveScopedExternalMcpConnectionSchema,
  setExternalMcpConnectionEnabledSchema,
  setExternalMcpExecutionModeSchema,
  setExternalMcpToolGrantSchema,
  wordPressApproveProposalSchema,
  wordPressConnectionRefSchema,
  wordPressProposalRefSchema,
  wordPressReadInspectInputSchema,
} from "@/shared/samExternalMcp";
import { wpProposeMutationInputSchema } from "@/shared/samWordPressWriteInputs";
import {
  deleteScopedExternalMcpConnection,
  disconnectScopedExternalMcpConnection,
  discardScopedExternalMcpLegacyQuarantine,
  getExternalMcpStatusAndConnections,
  importScopedExternalMcpJson,
  listScopedExternalMcpActivity,
  listScopedExternalMcpLegacyQuarantine,
  listScopedExternalMcpTools,
  listScopeExternalMcpActivity,
  listScopeExternalMcpTools,
  promoteScopedExternalMcpLegacyQuarantine,
  reconnectScopedExternalMcpConnection,
  refreshScopedExternalMcpCatalog,
  revokeScopedExternalMcpCredentials,
  rotateScopedExternalMcpCredential,
  saveScopedExternalMcpConnection,
  setScopedExternalMcpConnectionEnabled,
  setScopedExternalMcpExecutionMode,
  setScopedExternalMcpToolGrant,
  testScopedExternalMcpConnection,
} from "@/server/features/sam/mcp/samExternalMcpCapabilitiesHandler";

import {
  approveWordPressProposal,
  cancelWordPressProposal,
  executeWordPressProposal,
  getWordPressSiteCapabilities,
  inspectWordPressReadPreview,
  listScopeWordPressProposals,
  listWordPressProposals,
  proposeWordPressMutation,
  reconcileWordPressProposal,
  rejectWordPressProposal,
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

export const setExternalMcpExecutionModeFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(setExternalMcpExecutionModeSchema)
  .handler(async ({ data, context }) =>
    setScopedExternalMcpExecutionMode(context, data),
  );

export const listWordPressProposalsFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(wordPressConnectionRefSchema)
  .handler(async ({ data, context }) => listWordPressProposals(context, data));

export const proposeWordPressMutationFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(
    wordPressConnectionRefSchema.extend({
      proposal: wpProposeMutationInputSchema,
    }),
  )
  .handler(async ({ data, context }) =>
    proposeWordPressMutation(context, data),
  );

export const approveWordPressProposalFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(wordPressApproveProposalSchema)
  .handler(async ({ data, context }) =>
    approveWordPressProposal(context, data),
  );

export const rejectWordPressProposalFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(wordPressProposalRefSchema)
  .handler(async ({ data, context }) => rejectWordPressProposal(context, data));

export const cancelWordPressProposalFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(wordPressProposalRefSchema)
  .handler(async ({ data, context }) => cancelWordPressProposal(context, data));

export const executeWordPressProposalFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(wordPressProposalRefSchema)
  .handler(async ({ data, context }) =>
    executeWordPressProposal(context, data),
  );

export const reconcileWordPressProposalFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(wordPressProposalRefSchema)
  .handler(async ({ data, context }) =>
    reconcileWordPressProposal(context, data),
  );

export const reconnectExternalMcpConnectionFn = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(externalMcpScopedConnectionRefSchema)
  .handler(async ({ data, context }) =>
    reconnectScopedExternalMcpConnection(context, data),
  );

export const deleteExternalMcpConnectionFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(deleteExternalMcpConnectionSchema)
  .handler(async ({ data, context }) =>
    deleteScopedExternalMcpConnection(context, data),
  );

export const importExternalMcpJsonFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(importExternalMcpJsonSchema)
  .handler(async ({ data, context }) =>
    importScopedExternalMcpJson(context, data),
  );

export const listScopeExternalMcpToolsFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(externalMcpScopeInputSchema)
  .handler(async ({ data, context }) =>
    listScopeExternalMcpTools(context, data),
  );

export const listScopeExternalMcpActivityFn = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(listScopeExternalMcpActivitySchema)
  .handler(async ({ data, context }) =>
    listScopeExternalMcpActivity(context, data),
  );

export const listScopeWordPressProposalsFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(listScopeWordPressProposalsSchema)
  .handler(async ({ data, context }) =>
    listScopeWordPressProposals(context, data),
  );
