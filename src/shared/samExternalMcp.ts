import { z } from "zod";

export const externalMcpTransportSchema = z.enum(["streamable_http", "sse"]);
export type ExternalMcpTransport = z.infer<typeof externalMcpTransportSchema>;

export const externalMcpAuthTypeSchema = z.enum([
  "none",
  "bearer",
  "api_key_header",
]);
export type ExternalMcpAuthType = z.infer<typeof externalMcpAuthTypeSchema>;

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
