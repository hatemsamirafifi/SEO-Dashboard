import { jsonSchema, tool as defineTool, type ToolSet } from "ai";
import { z } from "zod";
import {
  wpProposeMutationInputSchema,
  type WordPressProposeMutationInput,
} from "@/shared/samWordPressWriteInputs";
import type { SamCapabilityDescriptor } from "../capabilities/samCapabilityRegistry";
import type { ExternalMcpScope } from "../mcp/SamExternalMcpRepository";
import { SamExternalMcpRepository } from "../mcp/SamExternalMcpRepository";
import { isOpenSeoWordPressWriteServerConnection } from "../mcp/samExternalMcpReadPolicy";
import { SamWordPressMutationService } from "./SamWordPressMutationService";

const proposalDefs: Array<{
  toolName: string;
  action: WordPressProposeMutationInput["action"];
  description: string;
  properties: Record<string, Record<string, unknown>>;
  required: string[];
}> = [
  {
    toolName: "wp_propose_draft_post",
    action: "create_draft_post",
    description:
      "Propose a new WordPress draft post for human review and approval. Does NOT publish or execute immediately.",
    properties: {
      connection_id: { type: "string" },
      title: { type: "string" },
      content: { type: "string" },
      excerpt: { type: "string" },
      slug: { type: "string" },
    },
    required: ["connection_id", "title", "content"],
  },
  {
    toolName: "wp_propose_draft_page",
    action: "create_draft_page",
    description:
      "Propose a new WordPress draft page for human review and approval. Does NOT publish or execute immediately.",
    properties: {
      connection_id: { type: "string" },
      title: { type: "string" },
      content: { type: "string" },
      excerpt: { type: "string" },
      slug: { type: "string" },
    },
    required: ["connection_id", "title", "content"],
  },
  {
    toolName: "wp_propose_draft_content_update",
    action: "update_draft_content",
    description:
      "Propose a content update on an existing draft (published posts become proposal_only). Requires human approval before execution.",
    properties: {
      connection_id: { type: "string" },
      post_id: { type: "integer" },
      title: { type: "string" },
      content: { type: "string" },
      excerpt: { type: "string" },
    },
    required: ["connection_id", "post_id"],
  },
  {
    toolName: "wp_propose_draft_seo_patch",
    action: "patch_draft_seo_metadata",
    description:
      "Propose an allowlisted Yoast SEO or Rank Math metadata change on a draft (proposal_only on published posts). Requires human approval.",
    properties: {
      connection_id: { type: "string" },
      post_id: { type: "integer" },
      seo_plugin: {
        type: "string",
        enum: ["wordpress-seo", "seo-by-rank-math"],
      },
      patch: { type: "object" },
    },
    required: ["connection_id", "post_id", "seo_plugin", "patch"],
  },
  {
    toolName: "wp_propose_draft_internal_links",
    action: "apply_draft_internal_links",
    description:
      "Propose targeted internal-link edits on a draft (proposal_only on published posts). Requires human approval.",
    properties: {
      connection_id: { type: "string" },
      post_id: { type: "integer" },
      operations: { type: "array", items: { type: "object" } },
    },
    required: ["connection_id", "post_id", "operations"],
  },
];

/**
 * Builds proposal-only WordPress draft tools for SAM when at least one active
 * WordPress /write connection is configured in `approval_required` mode.
 *
 * Security invariant: these tools ONLY create `pending` or `proposal_only`
 * records in `sam_mcp_approvals`. The LLM can never approve or execute writes.
 */
export async function buildWordPressProposalToolset(input: {
  scope: ExternalMcpScope;
  actorUserId: string;
  entryPoint: "chat_project" | "chat_standalone";
  repo?: SamExternalMcpRepository;
  mutationService?: SamWordPressMutationService;
}): Promise<{ tools: ToolSet; descriptors: SamCapabilityDescriptor[] }> {
  const repo = input.repo ?? new SamExternalMcpRepository();
  const active = await repo.listActiveConnectionsForScope(input.scope);
  const eligibleConnections = active.filter(
    (conn) =>
      conn.kind === "wordpress" &&
      conn.executionMode === "approval_required" &&
      isOpenSeoWordPressWriteServerConnection(conn),
  );
  if (eligibleConnections.length === 0) {
    return { tools: {}, descriptors: [] };
  }

  const allowedIds = new Set(eligibleConnections.map((c) => c.id));
  const service = input.mutationService ?? new SamWordPressMutationService();
  const tools: ToolSet = {};
  const descriptors: SamCapabilityDescriptor[] = [];

  for (const def of proposalDefs) {
    descriptors.push({
      name: def.toolName,
      description: def.description,
      source: "external_mcp",
      category: "external",
      requiredPermissions: ["allow_write_with_approval"],
      availability: "available",
      projectDependency: Boolean(input.scope.projectId),
      providerDependency: null,
      costClass: "free",
      sideEffect: "write",
      requiresApproval: true,
      evidenceProvenance: "external_untrusted",
      timeoutMs: 25_000,
      maxRetries: 0,
    });
    tools[def.toolName] = defineTool({
      description: def.description,
      inputSchema: jsonSchema({
        type: "object",
        additionalProperties: false,
        required: def.required,
        properties: def.properties,
      }),
      execute: async (rawArgs) => {
        const parsedArgs = z.record(z.string(), z.unknown()).safeParse(rawArgs);
        if (!parsedArgs.success) {
          return { ok: false, errorCode: "INVALID_TOOL_INPUT" };
        }
        const rawId = parsedArgs.data.connection_id;
        const connectionId = typeof rawId === "string" ? rawId : "";
        if (!allowedIds.has(connectionId)) {
          return { ok: false, errorCode: "PERMISSION_DENIED" };
        }
        const { connection_id: _cid, ...rest } = parsedArgs.data;
        const candidate = wpProposeMutationInputSchema.safeParse({
          action: def.action,
          ...rest,
        });
        if (!candidate.success) {
          return { ok: false, errorCode: "INVALID_TOOL_INPUT" };
        }
        try {
          const proposal = await service.proposeMutation(
            {
              scope: input.scope,
              connectionId,
              actorUserId: input.actorUserId,
            },
            candidate.data,
            { entryPoint: input.entryPoint },
          );
          return {
            ok: true,
            status: proposal.status,
            approvalId: proposal.id,
            executionPolicy: proposal.executionPolicy,
            riskLevel: proposal.riskLevel,
            message:
              proposal.status === "proposal_only"
                ? "Created a proposal_only change set (published content cannot be edited in Phase 3)."
                : "Created draft proposal awaiting explicit human approval in WordPress details -> Approvals.",
          };
        } catch {
          return { ok: false, errorCode: "PERMISSION_DENIED" };
        }
      },
    });
  }

  return { tools, descriptors };
}
