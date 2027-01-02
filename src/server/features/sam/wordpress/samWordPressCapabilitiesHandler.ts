import {
  listScopeWordPressProposalsSchema,
  wordPressApproveProposalSchema,
  wordPressConnectionRefSchema,
  wordPressProposalRefSchema,
  wordPressReadInspectInputSchema,
  type ExternalMcpScopeInput,
  type WordPressConnectionRef,
  type WordPressReadInspectInput,
} from "@/shared/samExternalMcp";
import {
  wpProposeMutationInputSchema,
  type WordPressProposeMutationInput,
} from "@/shared/samWordPressWriteInputs";
import {
  toExternalMcpActionError,
  toExternalMcpScope,
  type ExternalMcpActorContext,
} from "../mcp/samExternalMcpCapabilitiesSupport";
import { ExternalMcpClientError } from "../mcp/samExternalMcpClient";
import {
  SamWordPressAdapterService,
  WordPressAdapterError,
} from "./SamWordPressAdapterService";
import { SamWordPressMutationService } from "./SamWordPressMutationService";

type WordPressHandlerDeps = {
  adapter?: SamWordPressAdapterService;
  mutations?: SamWordPressMutationService;
};

function toRef(actor: ExternalMcpActorContext, input: WordPressConnectionRef) {
  return {
    scope: toExternalMcpScope(actor, input.scope),
    actorUserId: actor.userId,
    connectionId: input.connectionId,
  };
}

function toActionError(error: unknown) {
  const failure = toExternalMcpActionError(error);
  return error instanceof WordPressAdapterError
    ? { ...failure, error: error.userMessage }
    : failure;
}

export async function getWordPressSiteCapabilities(
  actor: ExternalMcpActorContext,
  input: WordPressConnectionRef,
  deps?: WordPressHandlerDeps,
) {
  try {
    const parsed = wordPressConnectionRefSchema.safeParse(input);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const adapter = deps?.adapter ?? new SamWordPressAdapterService();
    const capabilities = await adapter.getConnectionWordPressCapabilities(
      toRef(actor, parsed.data),
    );
    return { ok: true as const, ...capabilities };
  } catch (error) {
    return toActionError(error);
  }
}

export async function verifyWordPressSiteIdentity(
  actor: ExternalMcpActorContext,
  input: WordPressConnectionRef,
  deps?: WordPressHandlerDeps,
) {
  try {
    const parsed = wordPressConnectionRefSchema.safeParse(input);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const adapter = deps?.adapter ?? new SamWordPressAdapterService();
    const verified = await adapter.verifyAndSaveSiteIdentity(
      toRef(actor, parsed.data),
    );
    return { ok: true as const, ...verified };
  } catch (error) {
    return toActionError(error);
  }
}

export async function inspectWordPressReadPreview(
  actor: ExternalMcpActorContext,
  input: WordPressReadInspectInput,
  deps?: WordPressHandlerDeps,
) {
  try {
    const parsed = wordPressReadInspectInputSchema.safeParse(input);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const adapter = deps?.adapter ?? new SamWordPressAdapterService();
    const ref = toRef(actor, parsed.data);
    const preview = parsed.data.preview;
    switch (preview.ability) {
      case "list_content":
        return await adapter.listContent(ref, preview.args);
      case "get_content":
        return await adapter.getContent(ref, preview.args);
      case "get_seo_metadata":
        return await adapter.getSeoMetadata(ref, preview.args);
      case "inspect_internal_links":
        return await adapter.inspectInternalLinks(ref, preview.args);
      case "inspect_builder":
        return await adapter.inspectBuilder(ref, preview.args);
    }
  } catch (error) {
    return toActionError(error);
  }
}

export async function listWordPressProposals(
  actor: ExternalMcpActorContext,
  input: WordPressConnectionRef,
  deps?: WordPressHandlerDeps,
) {
  try {
    const parsed = wordPressConnectionRefSchema.safeParse(input);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const mutations = deps?.mutations ?? new SamWordPressMutationService();
    const proposals = await mutations.listProposals(toRef(actor, parsed.data));
    return { ok: true as const, proposals };
  } catch (error) {
    return toActionError(error);
  }
}

export async function proposeWordPressMutation(
  actor: ExternalMcpActorContext,
  input: WordPressConnectionRef & { proposal: WordPressProposeMutationInput },
  deps?: WordPressHandlerDeps,
) {
  try {
    const refParsed = wordPressConnectionRefSchema.safeParse({
      scope: input.scope,
      connectionId: input.connectionId,
    });
    const propParsed = wpProposeMutationInputSchema.safeParse(input.proposal);
    if (!refParsed.success || !propParsed.success) {
      throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    }
    const mutations = deps?.mutations ?? new SamWordPressMutationService();
    const approval = await mutations.proposeMutation(
      toRef(actor, refParsed.data),
      propParsed.data,
      { entryPoint: "direct_api" },
    );
    return { ok: true as const, approval };
  } catch (error) {
    return toActionError(error);
  }
}

export async function approveWordPressProposal(
  actor: ExternalMcpActorContext,
  input: {
    scope: WordPressConnectionRef["scope"];
    connectionId: string;
    approvalId: string;
    expectedPayloadHash: string;
    decisionNote?: string;
  },
  deps?: WordPressHandlerDeps,
) {
  try {
    const parsed = wordPressApproveProposalSchema.safeParse(input);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const mutations = deps?.mutations ?? new SamWordPressMutationService();
    const approval = await mutations.approveProposal(
      toRef(actor, parsed.data),
      parsed.data.approvalId,
      parsed.data.expectedPayloadHash,
      parsed.data.decisionNote,
    );
    return { ok: true as const, approval };
  } catch (error) {
    return toActionError(error);
  }
}

export async function rejectWordPressProposal(
  actor: ExternalMcpActorContext,
  input: {
    scope: WordPressConnectionRef["scope"];
    connectionId: string;
    approvalId: string;
    decisionNote?: string;
  },
  deps?: WordPressHandlerDeps,
) {
  try {
    const parsed = wordPressProposalRefSchema.safeParse(input);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const mutations = deps?.mutations ?? new SamWordPressMutationService();
    const approval = await mutations.rejectProposal(
      toRef(actor, parsed.data),
      parsed.data.approvalId,
      parsed.data.decisionNote,
    );
    return { ok: true as const, approval };
  } catch (error) {
    return toActionError(error);
  }
}

export async function cancelWordPressProposal(
  actor: ExternalMcpActorContext,
  input: {
    scope: WordPressConnectionRef["scope"];
    connectionId: string;
    approvalId: string;
    decisionNote?: string;
  },
  deps?: WordPressHandlerDeps,
) {
  try {
    const parsed = wordPressProposalRefSchema.safeParse(input);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const mutations = deps?.mutations ?? new SamWordPressMutationService();
    const approval = await mutations.cancelProposal(
      toRef(actor, parsed.data),
      parsed.data.approvalId,
      parsed.data.decisionNote,
    );
    return { ok: true as const, approval };
  } catch (error) {
    return toActionError(error);
  }
}

export async function executeWordPressProposal(
  actor: ExternalMcpActorContext,
  input: {
    scope: WordPressConnectionRef["scope"];
    connectionId: string;
    approvalId: string;
  },
  deps?: WordPressHandlerDeps,
) {
  try {
    const parsed = wordPressProposalRefSchema.safeParse(input);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const mutations = deps?.mutations ?? new SamWordPressMutationService();
    const outcome = await mutations.executeApprovedProposal(
      toRef(actor, parsed.data),
      parsed.data.approvalId,
    );
    if (!outcome.result.ok) {
      return toActionError(
        new ExternalMcpClientError(outcome.result.errorCode),
      );
    }
    return { ok: true as const, approval: outcome.approval };
  } catch (error) {
    return toActionError(error);
  }
}

export async function listScopeWordPressProposals(
  actor: ExternalMcpActorContext,
  input: {
    scope: ExternalMcpScopeInput;
    connectionId?: string;
    status?:
      | "all"
      | "pending"
      | "approved"
      | "consumed"
      | "rejected"
      | "expired"
      | "cancelled"
      | "stale"
      | "proposal_only";
    limit?: number;
  },
  deps?: WordPressHandlerDeps,
) {
  try {
    const parsed = listScopeWordPressProposalsSchema.safeParse(input);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const mutations = deps?.mutations ?? new SamWordPressMutationService();
    const proposals = await mutations.listProposalsForScope({
      scope: toExternalMcpScope(actor, parsed.data.scope),
      actorUserId: actor.userId,
      connectionId: parsed.data.connectionId,
      status: parsed.data.status === "all" ? undefined : parsed.data.status,
      limit: parsed.data.limit,
    });
    return { ok: true as const, proposals };
  } catch (error) {
    return toActionError(error);
  }
}

export async function reconcileWordPressProposal(
  actor: ExternalMcpActorContext,
  input: {
    scope: WordPressConnectionRef["scope"];
    connectionId: string;
    approvalId: string;
  },
  deps?: WordPressHandlerDeps,
) {
  try {
    const parsed = wordPressProposalRefSchema.safeParse(input);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const mutations = deps?.mutations ?? new SamWordPressMutationService();
    const outcome = await mutations.reconcileProposal(
      toRef(actor, parsed.data),
      parsed.data.approvalId,
    );
    if (!outcome.result.ok) {
      return toActionError(
        new ExternalMcpClientError(outcome.result.errorCode),
      );
    }
    return { ok: true as const, approval: outcome.approval };
  } catch (error) {
    return toActionError(error);
  }
}
