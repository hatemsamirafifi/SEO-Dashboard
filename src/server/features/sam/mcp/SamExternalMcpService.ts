/* eslint-disable max-lines -- keeps external MCP lifecycle mutations (CRUD, rotation, reconnect, delete, quarantine) together */
import { z } from "zod";
import { SamExternalMcpDiscoveryService } from "./SamExternalMcpDiscoveryService";
import {
  externalMcpAuthTypeSchema,
  externalMcpCostClassSchema,
  externalMcpTransportSchema,
} from "@/shared/samExternalMcp";
import {
  SamExternalMcpRepository,
  type ExternalMcpScope,
  type ExternalMcpConnection,
  type ExternalMcpConnectionRef,
} from "./SamExternalMcpRepository";
import {
  createSdkExternalMcpTransport,
  ExternalMcpClientError,
  type probeExternalMcpConnection,
  type ExternalMcpConnectionHealth,
} from "./samExternalMcpClient";
import {
  probeExternalMcpConnectionConfig,
  validateExternalMcpEndpointOrThrow,
} from "./samExternalMcpConnectionAccess";
import {
  encryptExternalMcpCredential,
  reencryptLegacyExternalMcpCredential,
  validateExternalMcpApiKeyHeaderName,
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
    const health = this.options.probe
      ? await this.testConnectionVersion(input, connection)
      : await this.testAndRefreshCatalog(input);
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

  refreshCatalog(
    input: ExternalMcpServiceConnectionRef & { signal?: AbortSignal },
  ) {
    return new SamExternalMcpDiscoveryService({
      repo: this.repo,
      transport: createSdkExternalMcpTransport(this.options.probeOptions),
    }).refreshCatalog(input);
  }

  private async testAndRefreshCatalog(
    input: ExternalMcpServiceConnectionRef,
  ): Promise<
    Pick<
      ExternalMcpConnectionHealth,
      "status" | "errorCode" | "toolCount" | "durationMs"
    >
  > {
    const started = Date.now();
    try {
      const { toolCount } = await this.refreshCatalog(input);
      return { status: "ok", toolCount, durationMs: Date.now() - started };
    } catch (error) {
      if (!(error instanceof ExternalMcpClientError)) throw error;
      return {
        status: "error",
        errorCode: error.code,
        toolCount: 0,
        durationMs: Date.now() - started,
      };
    }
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

  async reconnectConnection(input: ExternalMcpServiceConnectionRef) {
    await this.repo.assertAuthorizedScope(input.scope, input.actorUserId);
    const current = requireConnection(
      await this.repo.getConnectionForScope(input.scope, input.connectionId),
    );
    if (current.status !== "disconnected") return current;
    return requireConnection(
      await this.repo.reconnectConnection({
        ...input,
        expectedConfigVersion: current.configVersion,
        now: timestamp(),
      }),
    );
  }

  async deleteConnection(
    input: ExternalMcpServiceConnectionRef & { confirmName: string },
  ) {
    await this.repo.assertAuthorizedScope(input.scope, input.actorUserId);
    const current = requireConnection(
      await this.repo.getConnectionForScope(input.scope, input.connectionId),
    );
    if (input.confirmName.trim() !== current.name.trim()) {
      throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    }
    return requireConnection(
      await this.repo.deleteConnection({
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
      const health = await probeExternalMcpConnectionConfig({
        connection: {
          ...config,
          id,
          organizationId: input.organizationId,
          createdAt: now,
          updatedAt: now,
        },
        credential: credential && { ...credential, revokedAt: null },
        probe: this.options.probe,
        probeOptions: this.options.probeOptions,
      });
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
      endpointUrl: await validateExternalMcpEndpointOrThrow(
        data.endpointUrl,
        this.options.probeOptions,
      ),
    };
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
    return probeExternalMcpConnectionConfig({
      connection,
      credential: await this.repo.getActiveCredential({
        ...input,
        expectedConfigVersion: connection.configVersion,
      }),
      probe: this.options.probe,
      probeOptions: this.options.probeOptions,
    });
  }
}
