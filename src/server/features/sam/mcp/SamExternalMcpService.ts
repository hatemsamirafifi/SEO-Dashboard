import { z } from "zod";
import {
  externalMcpAuthTypeSchema,
  externalMcpCostClassSchema,
  externalMcpTransportSchema,
  type ExternalMcpServerConfig,
} from "@/shared/samExternalMcp";
import { validateExternalMcpEndpointUrl } from "@/server/lib/audit/url-policy";
import {
  SamExternalMcpRepository,
  type ExternalMcpScope,
  type ExternalMcpConnection,
  type ExternalMcpConnectionRef,
} from "./SamExternalMcpRepository";
import {
  ExternalMcpClientError,
  probeExternalMcpConnection,
} from "./samExternalMcpClient";
import {
  encryptExternalMcpCredential,
  reencryptLegacyExternalMcpCredential,
  resolveOriginBoundAuthHeaders,
  validateExternalMcpApiKeyHeaderName,
  type ExternalMcpActiveCredential,
  type ExternalMcpCredentialInput,
} from "./samExternalMcpCrypto";
import {
  importLegacyKvConnectionsToQuarantine,
  type ExternalMcpLegacyImportInput,
} from "./samExternalMcpLegacyImport";

export {
  importLegacyKvConnectionsToQuarantine,
  type ExternalMcpLegacyImportInput,
} from "./samExternalMcpLegacyImport";

const definitionSchema = z.strictObject({
  kind: z.enum(["generic_mcp", "wordpress"]).default("generic_mcp"),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).nullable().optional(),
  endpointUrl: z.string().trim().min(1).max(500),
  transport: externalMcpTransportSchema.default("streamable_http"),
  authKind: externalMcpAuthTypeSchema.default("none"),
  headerName: z.string().nullable().optional(),
  costClass: externalMcpCostClassSchema.default("unknown"),
  maxTimeoutMs: z.number().int().min(1_000).max(120_000).default(20_000),
});

export type ExternalMcpConnectionDefinition = z.input<typeof definitionSchema>;
export type ExternalMcpServiceConnectionRef = ExternalMcpConnectionRef & {
  actorUserId: string;
};
export type ExternalMcpCreateConnectionInput = {
  scope: ExternalMcpScope;
  actorUserId: string;
  config: ExternalMcpConnectionDefinition;
  credentialInput?: ExternalMcpCredentialInput;
};
export type ExternalMcpUpdateConnectionInput =
  ExternalMcpServiceConnectionRef & {
    patch: Partial<ExternalMcpConnectionDefinition>;
  };
export type ExternalMcpLegacyPromotionInput = {
  organizationId: string;
  quarantineId: string;
  actorUserId: string;
  scope: ExternalMcpScope;
  credentialInput?: ExternalMcpCredentialInput;
  /** Run a protocol probe before committing. Endpoint URL validation is always required. */
  requireValidation?: boolean;
};
export type ExternalMcpLegacyDiscardInput = Pick<
  ExternalMcpLegacyPromotionInput,
  "organizationId" | "quarantineId" | "actorUserId"
>;
export type ExternalMcpServiceOptions = {
  repo?: SamExternalMcpRepository;
  probe?: typeof probeExternalMcpConnection;
  probeOptions?: Parameters<typeof probeExternalMcpConnection>[2];
};

const timestamp = () => new Date().toISOString();

function requireConnection(
  row: ExternalMcpConnection | null,
): ExternalMcpConnection {
  if (!row) throw new ExternalMcpClientError("PERMISSION_DENIED");
  return row;
}

export class SamExternalMcpService {
  private readonly repo: SamExternalMcpRepository;

  constructor(private readonly options: ExternalMcpServiceOptions = {}) {
    this.repo = options.repo ?? new SamExternalMcpRepository();
  }

  async createConnection(input: ExternalMcpCreateConnectionInput) {
    await this.repo.assertAuthorizedScope(input.scope, input.actorUserId);
    const config = await this.validateConfig(input.config);
    const credential = input.credentialInput
      ? await encryptExternalMcpCredential(input.credentialInput, config)
      : undefined;
    return this.repo.createConnection({
      ...config,
      scope: input.scope,
      id: crypto.randomUUID(),
      actorUserId: input.actorUserId,
      now: timestamp(),
      credential,
    });
  }

  async updateConnection(input: ExternalMcpUpdateConnectionInput) {
    const current = await this.getAuthorizedConnection(input);
    const config = await this.validateConfig({
      kind: current.kind,
      name: current.name,
      description: current.description,
      endpointUrl: current.endpointUrl,
      transport: current.transport,
      authKind: current.authKind,
      headerName: current.headerName,
      costClass: current.costClass,
      maxTimeoutMs: current.maxTimeoutMs,
      ...input.patch,
    });
    return requireConnection(
      await this.repo.updateConnection({
        ...input,
        patch: config,
        now: timestamp(),
        expectedConfigVersion: current.configVersion,
      }),
    );
  }

  async testConnection(input: ExternalMcpServiceConnectionRef) {
    const connection = await this.getAuthorizedConnection(input);
    const health = await this.testConnectionVersion(input, connection);
    requireConnection(
      await this.repo.updateConnectionHealth({
        ...input,
        expectedConfigVersion: connection.configVersion,
        health,
        now: timestamp(),
      }),
    );
    return health;
  }

  async setConnectionEnabled(
    input: ExternalMcpServiceConnectionRef & { enabled: boolean },
  ) {
    const connection = await this.getAuthorizedConnection(input);
    const health = input.enabled
      ? await this.testConnectionVersion(input, connection)
      : undefined;
    if (health?.status === "error") {
      throw new ExternalMcpClientError(health.errorCode ?? "CONNECTION_FAILED");
    }
    return requireConnection(
      await this.repo.setConnectionEnabled({
        ...input,
        expectedConfigVersion: connection.configVersion,
        health,
        now: timestamp(),
      }),
    );
  }

  async rotateCredential(
    input: ExternalMcpServiceConnectionRef & {
      credentialInput: ExternalMcpCredentialInput;
    },
  ) {
    const connection = await this.getAuthorizedConnection(input);
    const credential = await encryptExternalMcpCredential(
      input.credentialInput,
      connection,
    );
    const row = await this.repo.rotateCredential({
      ...input,
      expectedConfigVersion: connection.configVersion,
      credential,
      now: timestamp(),
    });
    if (!row) throw new ExternalMcpClientError("PERMISSION_DENIED");
    return { version: row.version, keyId: row.keyId };
  }

  async revokeCredentials(input: ExternalMcpServiceConnectionRef) {
    const connection = await this.getAuthorizedConnection(input);
    return requireConnection(
      await this.repo.revokeActiveCredential({
        ...input,
        expectedConfigVersion: connection.configVersion,
        now: timestamp(),
      }),
    );
  }

  async disconnectConnection(input: ExternalMcpServiceConnectionRef) {
    await this.repo.assertAuthorizedScope(input.scope, input.actorUserId);
    const current = requireConnection(
      await this.repo.getConnectionForScope(input.scope, input.connectionId),
    );
    if (current.status === "disconnected") return current;
    return requireConnection(
      await this.repo.disconnectConnection({
        ...input,
        expectedConfigVersion: current.configVersion,
        now: timestamp(),
      }),
    );
  }

  importLegacyKvConnectionsToQuarantine(
    input: Omit<ExternalMcpLegacyImportInput, "repo">,
  ) {
    return importLegacyKvConnectionsToQuarantine({ ...input, repo: this.repo });
  }

  async listLegacyQuarantineForOrg(
    organizationId: string,
    actorUserId: string,
  ) {
    await this.repo.assertCanManageQuarantine(organizationId, actorUserId);
    return this.repo.listLegacyQuarantineForOrg(organizationId);
  }

  async promoteLegacyQuarantinedConnection(
    input: ExternalMcpLegacyPromotionInput,
  ) {
    if (input.organizationId !== input.scope?.organizationId) {
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }
    await this.repo.assertCanManageQuarantine(
      input.organizationId,
      input.actorUserId,
    );
    await this.repo.assertAuthorizedScope(input.scope, input.actorUserId);
    const row = await this.repo.getLegacyQuarantineEntry(
      input.organizationId,
      input.quarantineId,
    );
    if (row?.importStatus !== "quarantined")
      throw new ExternalMcpClientError("PERMISSION_DENIED");

    const config = await this.validateConfig({
      name: row.name,
      endpointUrl: row.endpointUrl,
      transport: row.transport,
      authKind: row.authKind,
      headerName: row.headerName,
      costClass: row.costClass,
      maxTimeoutMs: row.maxTimeoutMs,
    });
    if (
      !input.credentialInput &&
      config.authKind !== "none" &&
      row.credentialStatus !== "present"
    ) {
      throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
    }
    const credential = input.credentialInput
      ? await encryptExternalMcpCredential(input.credentialInput, config)
      : config.authKind === "none"
        ? undefined
        : await reencryptLegacyExternalMcpCredential(
            row.credentialCiphertext,
            config,
          );
    const id = crypto.randomUUID();
    const now = timestamp();
    if (input.requireValidation !== false) {
      const health = await this.probe(
        {
          ...config,
          id,
          organizationId: input.organizationId,
          createdAt: now,
          updatedAt: now,
        },
        credential && { ...credential, revokedAt: null },
      );
      if (health.status !== "ok") {
        throw new ExternalMcpClientError(
          health.errorCode ?? "CONNECTION_FAILED",
        );
      }
    }
    try {
      return await this.repo.markLegacyQuarantinePromoted({
        ...config,
        scope: input.scope,
        quarantineId: input.quarantineId,
        actorUserId: input.actorUserId,
        id,
        credential,
        now,
      });
    } catch (error) {
      const current = await this.repo.getLegacyQuarantineEntry(
        input.organizationId,
        input.quarantineId,
      );
      if (current?.importStatus !== "quarantined")
        throw new ExternalMcpClientError("PERMISSION_DENIED");
      throw error;
    }
  }

  async discardLegacyQuarantinedConnection(
    input: ExternalMcpLegacyDiscardInput,
  ) {
    await this.repo.assertCanManageQuarantine(
      input.organizationId,
      input.actorUserId,
    );
    if (
      !(await this.repo.markLegacyQuarantineDiscarded(
        input.organizationId,
        input.quarantineId,
      ))
    ) {
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }
  }

  private async validateConfig(input: ExternalMcpConnectionDefinition) {
    const parsed = definitionSchema.safeParse(input);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const { data } = parsed;
    const headerName =
      data.authKind === "api_key_header"
        ? validateExternalMcpApiKeyHeaderName(data.headerName)
        : null;
    return {
      ...data,
      headerName,
      endpointUrl: await this.validateEndpoint(data.endpointUrl),
    };
  }

  private async validateEndpoint(url: string) {
    try {
      return await validateExternalMcpEndpointUrl(
        url,
        this.options.probeOptions,
      );
    } catch {
      throw new ExternalMcpClientError("EGRESS_BLOCKED");
    }
  }

  private async getAuthorizedConnection(
    input: ExternalMcpServiceConnectionRef,
  ) {
    await this.repo.assertAuthorizedScope(input.scope, input.actorUserId);
    const row = requireConnection(
      await this.repo.getConnectionForScope(input.scope, input.connectionId),
    );
    if (row.status === "disconnected")
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    return row;
  }

  private async testConnectionVersion(
    input: ExternalMcpServiceConnectionRef,
    connection: ExternalMcpConnection,
  ) {
    return this.probe(
      connection,
      await this.repo.getActiveCredential({
        ...input,
        expectedConfigVersion: connection.configVersion,
      }),
    );
  }

  private async probe(
    connection: z.output<typeof definitionSchema> &
      Pick<
        ExternalMcpConnection,
        "id" | "organizationId" | "createdAt" | "updatedAt"
      >,
    credential?: ExternalMcpActiveCredential | null,
  ) {
    const endpointUrl = await this.validateEndpoint(connection.endpointUrl);
    const headers = await resolveOriginBoundAuthHeaders({
      expectedOrigin: new URL(connection.endpointUrl).origin,
      targetUrl: endpointUrl,
      authKind: connection.authKind,
      headerName: connection.headerName,
      activeCredential: credential,
    });
    const config: ExternalMcpServerConfig = {
      id: connection.id,
      organizationId: connection.organizationId,
      name: connection.name,
      endpointUrl,
      authType: connection.authKind,
      transport: connection.transport,
      headerName: connection.headerName,
      costClass: connection.costClass,
      maxTimeoutMs: connection.maxTimeoutMs,
      enabled: true,
      allowedTools: [],
      blockedTools: [],
      readOnlyTools: [],
      requireApprovalForWrites: true,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    };
    const probe = this.options.probe ?? probeExternalMcpConnection;
    const { status, errorCode, toolCount, durationMs } = await probe(
      config,
      headers,
      this.options.probeOptions,
    );
    return { status, errorCode, toolCount, durationMs };
  }
}
