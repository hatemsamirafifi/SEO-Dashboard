import { and, eq, exists, isNull, lt, ne, notExists, sql } from "drizzle-orm";
import type { db } from "@/db";
import type * as sam from "@/db/sam.schema";
import type { ExternalMcpErrorCode } from "@/shared/samExternalMcp";
import {
  ExternalMcpClientError,
  MAX_DISCOVERED_TOOLS,
} from "./samExternalMcpClient";
import {
  canonicalizeJson,
  computeSchemaFingerprint,
  validateRemoteJsonSchema,
} from "./samExternalMcpSchemaValidator";

export type ExternalMcpScope = { organizationId: string } & (
  | { projectId: string; ownerUserId?: null }
  | { projectId?: null; ownerUserId: string }
);
export type ExternalMcpConnection = typeof sam.samMcpConnections.$inferSelect;
export type ExternalMcpTool = typeof sam.samMcpTools.$inferSelect;
export type ExternalMcpConnectionRef = {
  scope: ExternalMcpScope;
  connectionId: string;
};
export type ExternalMcpDiscoveredTool = Pick<
  ExternalMcpTool,
  "id" | "remoteName" | "modelAlias"
> &
  Partial<
    Pick<
      ExternalMcpTool,
      "abilitySlug" | "identityDiscriminator" | "description" | "sideEffectHint"
    >
  > & {
    inputSchema: unknown;
    outputSchema?: unknown;
  };
export type ExternalMcpCatalogSnapshot = ExternalMcpConnectionRef & {
  expectedConfigVersion: number;
  expectedCatalogVersion: number;
  tools: readonly ExternalMcpDiscoveredTool[];
  now: string;
};

export type ExternalMcpQueryDb = Pick<
  typeof db,
  "select" | "insert" | "update"
>;

export function scopeColumns(scope: ExternalMcpScope) {
  const { organizationId, projectId, ownerUserId } = scope;
  if (typeof organizationId === "string" && organizationId) {
    if (typeof projectId === "string" && projectId && ownerUserId == null) {
      return { organizationId, projectId, ownerUserId: null };
    }
    if (typeof ownerUserId === "string" && ownerUserId && projectId == null) {
      return { organizationId, projectId: null, ownerUserId };
    }
  }
  throw new ExternalMcpClientError("PERMISSION_DENIED");
}

export function scopeWhere(
  table: typeof sam.samMcpConnections,
  scope: ExternalMcpScope,
) {
  const { organizationId, projectId, ownerUserId } = scopeColumns(scope);
  return and(
    eq(table.organizationId, organizationId),
    projectId ? eq(table.projectId, projectId) : isNull(table.projectId),
    ownerUserId
      ? eq(table.ownerUserId, ownerUserId)
      : isNull(table.ownerUserId),
  );
}

export function metadataCode(code: string | null | undefined): string | null {
  if (code == null) return null;
  if (!/^[a-z\d][a-z\d_-]{0,79}$/i.test(code)) {
    throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
  }
  return code;
}

export function healthFields(
  health: {
    status: "ok" | "error";
    errorCode?: ExternalMcpErrorCode;
  },
  now: string,
) {
  return {
    healthStatus: health.status,
    healthCode: health.errorCode ?? null,
    lastCheckedAt: now,
    ...(health.status === "ok" ? { lastSuccessAt: now } : {}),
  };
}

export async function prepareCatalog(input: ExternalMcpCatalogSnapshot) {
  if (input.tools.length > MAX_DISCOVERED_TOOLS) {
    throw new ExternalMcpClientError("TOOL_DISCOVERY_FAILED");
  }
  const identities = new Set<string>();
  return Promise.all(
    input.tools.map(async (tool) => {
      const identityDiscriminator = tool.identityDiscriminator ?? "mcp_tool";
      const identity = JSON.stringify([tool.remoteName, identityDiscriminator]);
      if (identities.has(identity))
        throw new ExternalMcpClientError("TOOL_DISCOVERY_FAILED");
      identities.add(identity);
      const schema = validateRemoteJsonSchema(tool.inputSchema);
      const output =
        tool.outputSchema === undefined
          ? undefined
          : validateRemoteJsonSchema(tool.outputSchema);
      if (!schema.valid || output?.valid === false) {
        throw new ExternalMcpClientError("INVALID_TOOL_SCHEMA");
      }
      const outputSchema = output?.schema ?? null;
      return {
        organizationId: input.scope.organizationId,
        connectionId: input.connectionId,
        id: tool.id,
        remoteName: tool.remoteName,
        modelAlias: tool.modelAlias,
        abilitySlug: tool.abilitySlug ?? null,
        identityDiscriminator,
        description: tool.description ?? "",
        inputSchemaJson: canonicalizeJson(schema.schema),
        outputSchemaJson: outputSchema && canonicalizeJson(outputSchema),
        schemaFingerprint: await computeSchemaFingerprint({
          inputSchema: schema.schema,
          outputSchema,
        }),
        sideEffectHint: tool.sideEffectHint ?? "unknown",
        lastSeenAt: input.now,
        retiredAt: null,
      };
    }),
  );
}

export function catalogStatements(
  tx: ExternalMcpQueryDb,
  tables: Pick<
    typeof sam,
    "samMcpConnections" | "samMcpTools" | "samMcpToolGrants"
  >,
  input: ExternalMcpCatalogSnapshot,
  records: Awaited<ReturnType<typeof prepareCatalog>>,
) {
  const {
    samMcpConnections: connections,
    samMcpTools: tools,
    samMcpToolGrants: grants,
  } = tables;
  const scoped = and(
    scopeWhere(connections, input.scope),
    eq(connections.id, input.connectionId),
  );
  const expected = and(
    scoped,
    eq(connections.configVersion, input.expectedConfigVersion),
    eq(connections.catalogVersion, input.expectedCatalogVersion),
  );
  const current = tx
    .select({ version: connections.catalogVersion })
    .from(connections)
    .where(and(expected, ne(connections.status, "disconnected")));
  const catalogVersion = input.expectedCatalogVersion + 1;
  const statements: Promise<unknown>[] = [
    // Serialize catalog and grant writers on the connection row.
    tx
      .update(connections)
      .set({ catalogVersion: connections.catalogVersion })
      .where(scoped),
  ];
  // Six rows use 90 binds, leaving room for the version guard under D1's
  // 100-parameter limit. The guard makes a stale snapshot a no-op.
  for (let offset = 0; offset < records.length; offset += 6) {
    const rows = records.slice(offset, offset + 6).map(
      (record) => sql`
      select ${record.organizationId}, ${record.connectionId}, ${record.id}, ${record.remoteName},
        ${record.modelAlias}, ${record.abilitySlug}, ${record.identityDiscriminator}, ${record.description},
        ${record.inputSchemaJson}, ${record.outputSchemaJson}, ${record.schemaFingerprint},
        cast(${catalogVersion} as integer), ${record.sideEffectHint}, ${record.lastSeenAt}, ${record.retiredAt}
    `,
    );
    statements.push(
      tx
        .insert(tools)
        .select(
          sql`
      select * from (${sql.join(rows, sql` union all `)}) as discovered where ${exists(current)}
    `,
        )
        .onConflictDoUpdate({
          target: [
            tools.organizationId,
            tools.connectionId,
            tools.remoteName,
            tools.identityDiscriminator,
          ],
          set: {
            description: sql`excluded.description`,
            inputSchemaJson: sql`excluded.input_schema_json`,
            outputSchemaJson: sql`excluded.output_schema_json`,
            schemaFingerprint: sql`excluded.schema_fingerprint`,
            catalogVersion: sql`excluded.catalog_version`,
            sideEffectHint: sql`excluded.side_effect_hint`,
            lastSeenAt: sql`excluded.last_seen_at`,
            retiredAt: null,
          },
          // An ability remap needs a new identity. Leaving the old row at its
          // previous catalog version retires it and revokes its standing grant.
          setWhere: sql`${tools.abilitySlug} IS NOT DISTINCT FROM excluded.ability_slug`,
        }),
    );
  }
  const belongs = (table: typeof tools | typeof grants) =>
    and(
      eq(table.organizationId, input.scope.organizationId),
      eq(table.connectionId, input.connectionId),
    );
  return {
    statements: [
      ...statements,
      tx
        .update(tools)
        .set({ retiredAt: input.now })
        .where(
          and(
            belongs(tools),
            lt(tools.catalogVersion, catalogVersion),
            isNull(tools.retiredAt),
            exists(current),
          ),
        ),
      tx
        .update(grants)
        .set({ revokedAt: input.now })
        .where(
          and(
            belongs(grants),
            isNull(grants.revokedAt),
            exists(current),
            notExists(
              tx
                .select({ id: tools.id })
                .from(tools)
                .where(
                  and(
                    belongs(tools),
                    eq(tools.id, grants.toolId),
                    eq(tools.schemaFingerprint, grants.schemaFingerprint),
                    eq(tools.catalogVersion, catalogVersion),
                    isNull(tools.retiredAt),
                  ),
                ),
            ),
          ),
        ),
    ],
    advance: tx
      .update(connections)
      .set({ catalogVersion })
      .where(and(expected, ne(connections.status, "disconnected")))
      .returning({ catalogVersion: connections.catalogVersion }),
  };
}
