/* eslint-disable max-lines -- keeps all scoped external MCP Zod DTOs and schemas in one cohesive contract module */
import { z } from "zod";
import {
  wpListContentInputSchema,
  wpGetContentInputSchema,
  wpGetSeoMetadataInputSchema,
  wpInspectInternalLinksInputSchema,
  wpInspectBuilderInputSchema,
} from "./samWordPressInputs";

export const externalMcpTransportSchema = z.enum(["streamable_http", "sse"]);
export type ExternalMcpTransport = z.infer<typeof externalMcpTransportSchema>;

export const externalMcpAuthTypeSchema = z.enum([
  "none",
  "bearer",
  "api_key_header",
  "basic_app_password",
]);
export type ExternalMcpAuthType = z.infer<typeof externalMcpAuthTypeSchema>;

export const externalMcpErrorCodeSchema = z.enum([
  "CONNECTION_FAILED",
  "AUTHENTICATION_FAILED",
  "PROTOCOL_ERROR",
  "TOOL_DISCOVERY_FAILED",
  "TOOL_TIMEOUT",
  "INVALID_TOOL_SCHEMA",
  "INVALID_TOOL_INPUT",
  "PERMISSION_DENIED",
  "SERVER_UNAVAILABLE",
  "EGRESS_BLOCKED",
  "EXECUTION_UNCERTAIN",
  "CONFLICT_STALE_REVISION",
  "APPROVAL_REQUIRED",
  "APPROVAL_STALE",
  "IDEMPOTENCY_CONFLICT",
]);
export type ExternalMcpErrorCode = z.infer<typeof externalMcpErrorCodeSchema>;

export const externalMcpCostClassSchema = z.enum([
  "free",
  "configured_quota",
  "paid",
  "unknown",
]);
export type ExternalMcpCostClass = z.infer<typeof externalMcpCostClassSchema>;

export const externalMcpServerConfigSchema = z.object({
  id: z.string().min(1).max(100),
  organizationId: z.string().min(1).max(120),
  name: z.string().trim().min(1).max(120),
  endpointUrl: z.string().trim().url().max(500),
  transport: externalMcpTransportSchema.default("streamable_http"),
  enabled: z.boolean().default(true),
  authType: externalMcpAuthTypeSchema.default("none"),
  headerName: z
    .string()
    .trim()
    .max(80)
    .regex(/^[A-Za-z0-9-]*$/, "Invalid HTTP header name")
    .nullable()
    .optional(),
  allowedTools: z.array(z.string().min(1).max(120)).max(200).default([]),
  blockedTools: z.array(z.string().min(1).max(120)).max(200).default([]),
  readOnlyTools: z.array(z.string().min(1).max(120)).max(200).default([]),
  requireApprovalForWrites: z.boolean().default(true),
  maxTimeoutMs: z.number().int().min(1_000).max(120_000).default(20_000),
  costClass: externalMcpCostClassSchema.default("unknown"),
  credentialCiphertext: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ExternalMcpServerConfig = z.infer<
  typeof externalMcpServerConfigSchema
>;

export const externalMcpServerPublicSchema = externalMcpServerConfigSchema
  .omit({ credentialCiphertext: true })
  .extend({ hasCredential: z.boolean() });
export type ExternalMcpServerPublic = z.infer<
  typeof externalMcpServerPublicSchema
>;

export const saveExternalMcpServerInputSchema = z.object({
  id: z.string().min(1).max(100).optional(),
  name: z.string().trim().min(1).max(120),
  endpointUrl: z.string().trim().url().max(500),
  transport: externalMcpTransportSchema.default("streamable_http"),
  enabled: z.boolean().default(true),
  authType: externalMcpAuthTypeSchema.default("none"),
  headerName: z
    .string()
    .trim()
    .max(80)
    .regex(/^[A-Za-z0-9-]*$/, "Invalid HTTP header name")
    .nullable()
    .optional(),
  credential: z.string().max(4000).nullable().optional(),
  allowedTools: z.array(z.string().min(1).max(120)).max(200).default([]),
  blockedTools: z.array(z.string().min(1).max(120)).max(200).default([]),
  readOnlyTools: z.array(z.string().min(1).max(120)).max(200).default([]),
  requireApprovalForWrites: z.boolean().default(true),
  maxTimeoutMs: z.number().int().min(1_000).max(120_000).default(20_000),
  costClass: externalMcpCostClassSchema.default("unknown"),
});
export type SaveExternalMcpServerInput = z.infer<
  typeof saveExternalMcpServerInputSchema
>;

export function toExternalMcpPublic(
  config: ExternalMcpServerConfig,
): ExternalMcpServerPublic {
  const { credentialCiphertext, ...rest } = config;
  return {
    ...rest,
    hasCredential: Boolean(credentialCiphertext),
  };
}

export const externalMcpEgressModeSchema = z.enum([
  "disabled",
  "pinned_gateway",
  "workers_platform_https_only",
]);
export type ExternalMcpEgressModeDto = z.infer<
  typeof externalMcpEgressModeSchema
>;

export const externalMcpScopeInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("project"),
    projectId: z.string().trim().min(1).max(120),
  }),
  z.strictObject({
    kind: z.literal("standalone"),
  }),
]);
export type ExternalMcpScopeInput = z.infer<typeof externalMcpScopeInputSchema>;

export const externalMcpCredentialInputSchema = z.discriminatedUnion(
  "authKind",
  [
    z.strictObject({
      authKind: z.literal("bearer"),
      token: z.string().min(1).max(4000),
    }),
    z.strictObject({
      authKind: z.literal("api_key_header"),
      headerName: z.string().trim().min(1).max(80),
      apiKey: z.string().min(1).max(4000),
    }),
    z.strictObject({
      authKind: z.literal("basic_app_password"),
      username: z.string().min(1).max(4000),
      appPassword: z.string().min(1).max(4000),
    }),
  ],
);
export type ExternalMcpCredentialPayload = z.infer<
  typeof externalMcpCredentialInputSchema
>;

export const externalMcpConnectionConfigSchema = z.strictObject({
  kind: z.enum(["generic_mcp", "wordpress"]).default("generic_mcp"),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).nullable().optional(),
  endpointUrl: z.string().trim().min(1).max(500),
  transport: externalMcpTransportSchema.default("streamable_http"),
  authKind: externalMcpAuthTypeSchema.default("none"),
  headerName: z.string().trim().max(80).nullable().optional(),
  costClass: externalMcpCostClassSchema.default("unknown"),
  maxTimeoutMs: z.number().int().min(1_000).max(120_000).default(20_000),
});
export type ExternalMcpConnectionConfigInput = z.input<
  typeof externalMcpConnectionConfigSchema
>;

export const saveScopedExternalMcpConnectionSchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  connectionId: z.string().trim().min(1).max(120).optional(),
  config: externalMcpConnectionConfigSchema,
  credential: externalMcpCredentialInputSchema.optional(),
});

export const externalMcpScopedConnectionRefSchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  connectionId: z.string().trim().min(1).max(120),
});

export const setExternalMcpConnectionEnabledSchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  connectionId: z.string().trim().min(1).max(120),
  enabled: z.boolean(),
});

export const rotateExternalMcpCredentialSchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  connectionId: z.string().trim().min(1).max(120),
  credential: externalMcpCredentialInputSchema,
});

export const setExternalMcpToolGrantSchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  connectionId: z.string().trim().min(1).max(120),
  toolId: z.string().trim().min(1).max(160),
  effect: z.enum(["allow_read", "allow_write_with_approval", "deny"]),
  schemaFingerprint: z.string().trim().min(16).max(128),
});

export const setExternalMcpExecutionModeSchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  connectionId: z.string().trim().min(1).max(120),
  executionMode: z.enum(["analysis_only", "approval_required"]),
});

export const wordPressProposalRefSchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  connectionId: z.string().trim().min(1).max(120),
  approvalId: z.string().trim().min(1).max(120),
  decisionNote: z.string().trim().max(500).optional(),
});

export const wordPressApproveProposalSchema = wordPressProposalRefSchema.extend(
  {
    expectedPayloadHash: z.string().regex(/^[a-f0-9]{64}$/),
  },
);

export const deleteExternalMcpConnectionSchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  connectionId: z.string().trim().min(1).max(120),
  confirmName: z.string().trim().min(1).max(120),
});

export const importExternalMcpJsonSchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  rawJson: z.string().min(1).max(100_000),
});

export const listScopeExternalMcpActivitySchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  connectionId: z.string().trim().min(1).max(120).optional(),
  category: z
    .enum([
      "all",
      "connection",
      "discovery",
      "execution",
      "approval",
      "security",
      "failure",
    ])
    .default("all"),
  search: z.string().trim().max(120).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const listScopeWordPressProposalsSchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  connectionId: z.string().trim().min(1).max(120).optional(),
  status: z
    .enum([
      "all",
      "pending",
      "approved",
      "consumed",
      "rejected",
      "expired",
      "cancelled",
      "stale",
      "proposal_only",
    ])
    .default("all"),
  limit: z.number().int().min(1).max(100).optional(),
});

export const listExternalMcpActivitySchema = z.strictObject({
  scope: externalMcpScopeInputSchema,
  connectionId: z.string().trim().min(1).max(120),
  limit: z.number().int().min(1).max(100).optional(),
});

export const promoteExternalMcpLegacyQuarantineSchema = z.strictObject({
  quarantineId: z.string().trim().min(1).max(160),
  scope: externalMcpScopeInputSchema,
  credential: externalMcpCredentialInputSchema.optional(),
  requireValidation: z.boolean().default(true),
});

export const discardExternalMcpLegacyQuarantineSchema = z.strictObject({
  quarantineId: z.string().trim().min(1).max(160),
});

export type ExternalMcpPublicConnection = {
  id: string;
  kind: "generic_mcp" | "wordpress";
  name: string;
  description: string | null;
  endpointUrl: string;
  transport: ExternalMcpTransport;
  authKind: ExternalMcpAuthType;
  headerName: string | null;
  costClass: ExternalMcpCostClass;
  maxTimeoutMs: number;
  executionMode: "analysis_only" | "approval_required" | "autonomous";
  status: "active" | "disabled" | "disconnected";
  configVersion: number;
  catalogVersion: number;
  healthStatus: "unknown" | "ok" | "error";
  healthCode: string | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  disabledAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ExternalMcpPublicTool = {
  id: string;
  connectionId?: string;
  connectionName?: string;
  modelAlias: string;
  remoteName: string;
  identityDiscriminator: "mcp_tool" | "wp_ability";
  abilitySlug: string | null;
  description: string;
  inputSchemaJson?: string;
  sideEffectHint: "read" | "write" | "unknown";
  riskClass?: string;
  isReadEligible: boolean;
  isWriteEligible?: boolean;
  schemaFingerprint: string;
  catalogVersion: number;
  lastSeenAt?: string;
  grantEffect: "allow_read" | "allow_write_with_approval" | "deny" | null;
  grantMatchesSchema: boolean;
  grantedAt: string | null;
};

export type ExternalMcpScopeActivityItem = {
  id: string;
  source: "operation" | "approval";
  connectionId: string;
  connectionName: string;
  eventType: string;
  statusCode: string | null;
  errorCode: string | null;
  durationMs: number | null;
  note: string | null;
  approvalId: string | null;
  createdAt: string;
};

export type ExternalMcpPublicActivity = {
  id: string;
  eventType: string;
  statusCode: string | null;
  errorCode: string | null;
  durationMs: number | null;
  createdAt: string;
};

export type ExternalMcpPublicLegacyEntry = {
  id: string;
  legacyServerId: string;
  name: string;
  endpointUrl: string;
  transport: ExternalMcpTransport;
  authKind: ExternalMcpAuthType;
  headerName: string | null;
  costClass: ExternalMcpCostClass;
  credentialStatus: "none" | "present" | "unreadable";
  importStatus: "quarantined" | "promoted" | "discarded";
  promotedConnectionId: string | null;
  importedAt: string;
};

export type ExternalMcpActionError = {
  ok: false;
  errorCode: ExternalMcpErrorCode;
  error: string;
};

export function externalMcpScopeQueryKey(scope: ExternalMcpScopeInput) {
  return [
    "sam",
    "external-mcp",
    scope.kind,
    scope.kind === "project" ? scope.projectId : "standalone",
  ] as const;
}

export { wordPressPermalinkModeSchema } from "./samWordPressEndpoint";

export const wordPressConnectionRefSchema =
  externalMcpScopedConnectionRefSchema;
export type WordPressConnectionRef = z.infer<
  typeof wordPressConnectionRefSchema
>;

export const wordPressPluginKindSchema = z.enum(["seo", "builder", "mcp"]);
export const wordPressPluginSupportSchema = z.enum([
  "supported",
  "supported_read",
  "supported_draft_write",
  "detection_only",
  "ownership_detection_only",
  "inactive",
]);
const pluginSnapshot = z.object({
  pluginSlug: z.string(),
  pluginKind: wordPressPluginKindSchema,
  displayName: z.string(),
  version: z.string().nullable(),
  active: z.boolean(),
  supportStatus: wordPressPluginSupportSchema,
  updatedAt: z.string(),
});
export const wordPressSiteSnapshotPublicSchema = z.object({
  site: z.object({
    siteUrl: z.string(),
    homeUrl: z.string(),
    blogId: z.number().int(),
    isMultisite: z.boolean(),
    isSubdirectoryInstall: z.boolean(),
    siteName: z.string(),
    wpVersion: z.string(),
    phpVersion: z.string(),
    mcpAdapterVersion: z.string().nullable(),
    companionVersion: z.string(),
    contractVersion: z.string(),
    locale: z.string(),
    timezone: z.string(),
    activeThemeName: z.string().nullable(),
    activeThemeStylesheet: z.string().nullable(),
    activeThemeVersion: z.string().nullable(),
    readPublicGranted: z.boolean(),
    readPrivateGranted: z.boolean(),
    writeCreateDraftGranted: z.boolean().optional().default(false),
    writeEditDraftGranted: z.boolean().optional().default(false),
    writeEditDraftSeoGranted: z.boolean().optional().default(false),
    siteIdentityHash: z.string(),
    lastVerifiedAt: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  detectedPlugins: z.array(pluginSnapshot),
  contentTypes: z.array(
    z.object({
      postType: z.string(),
      label: z.string(),
      public: z.boolean(),
      readable: z.boolean(),
      updatedAt: z.string(),
    }),
  ),
  seoPluginsSummary: z.array(pluginSnapshot),
  elementorDetected: z.boolean(),
  unsupportedCapabilities: z.array(z.string()),
});
export type WordPressSiteSnapshotPublic = z.infer<
  typeof wordPressSiteSnapshotPublicSchema
>;

export const wordPressReadInspectInputSchema =
  wordPressConnectionRefSchema.extend({
    preview: z.discriminatedUnion("ability", [
      z.strictObject({
        ability: z.literal("list_content"),
        args: wpListContentInputSchema,
      }),
      z.strictObject({
        ability: z.literal("get_content"),
        args: wpGetContentInputSchema,
      }),
      z.strictObject({
        ability: z.literal("get_seo_metadata"),
        args: wpGetSeoMetadataInputSchema,
      }),
      z.strictObject({
        ability: z.literal("inspect_internal_links"),
        args: wpInspectInternalLinksInputSchema,
      }),
      z.strictObject({
        ability: z.literal("inspect_builder"),
        args: wpInspectBuilderInputSchema,
      }),
    ]),
  });
export type WordPressReadInspectInput = z.infer<
  typeof wordPressReadInspectInputSchema
>;
