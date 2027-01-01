import {
  wordPressConnectionRefSchema,
  wordPressReadInspectInputSchema,
  type WordPressConnectionRef,
  type WordPressReadInspectInput,
} from "@/shared/samExternalMcp";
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

type WordPressHandlerDeps = { adapter?: SamWordPressAdapterService };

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
