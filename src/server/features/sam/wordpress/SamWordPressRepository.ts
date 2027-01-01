import { and, eq, exists, ne, sql } from "drizzle-orm";
import { runBatch } from "@/db/runBatch";
import * as sqlite from "@/db/sam.schema";
import { wordPressSiteSnapshotPublicSchema } from "@/shared/samExternalMcp";
import { getWordPressSiteUrlFromEndpoint } from "@/shared/samWordPressEndpoint";
import {
  SamExternalMcpRepository,
  type ExternalMcpRepositoryDb,
  type ExternalMcpScope,
} from "../mcp/SamExternalMcpRepository";
import type { ExternalMcpServiceConnectionRef } from "../mcp/SamExternalMcpService";
import { ExternalMcpClientError } from "../mcp/samExternalMcpClient";
import {
  scopeWhere,
  type ExternalMcpQueryDb,
} from "../mcp/samExternalMcpRepositoryQueries";
import { computeSchemaFingerprint } from "../mcp/samExternalMcpSchemaValidator";
import type { WordPressSiteSnapshot } from "./samWordPressContracts";

type SnapshotRows = Pick<
  WordPressSiteSnapshot,
  "detectedPlugins" | "contentTypes"
> & {
  site: Omit<WordPressSiteSnapshot["site"], "createdAt">;
};

type SnapshotWrite = ExternalMcpServiceConnectionRef & {
  expectedConfigVersion: number;
  expectedCatalogVersion: number;
  snapshot: SnapshotRows;
};

export function computeWordPressSiteIdentityHash(
  identity: Pick<
    SnapshotRows["site"],
    "siteUrl" | "homeUrl" | "blogId" | "isMultisite"
  >,
) {
  return computeSchemaFingerprint([
    canonicalUrl(identity.siteUrl),
    canonicalUrl(identity.homeUrl),
    identity.blogId,
    identity.isMultisite,
  ]);
}

function canonicalUrl(url: string) {
  return new URL(url).href.replace(/\/+$/, "");
}

export class SamWordPressRepository {
  constructor(private readonly injectedDb?: ExternalMcpRepositoryDb) {}

  private async context() {
    if (this.injectedDb) {
      return {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- libSQL and D1 use the same SQLite select builders
        db: this.injectedDb as unknown as Pick<ExternalMcpQueryDb, "select">,
        ...sqlite,
      };
    }
    const [{ db }, schema] = await Promise.all([
      import("@/db"),
      import("@/db/schema"),
    ]);
    return { db, ...schema };
  }

  async saveVerifiedSiteSnapshot(input: SnapshotWrite) {
    const repo = new SamExternalMcpRepository(this.injectedDb);
    await repo.assertAuthorizedScope(input.scope, input.actorUserId);
    const {
      samMcpConnections: connections,
      samWordPressSites: sites,
      samWordPressDetectedPlugins: plugins,
      samWordPressContentTypes: types,
    } = await this.context();
    const { site, detectedPlugins, contentTypes } = input.snapshot;
    const key = {
      organizationId: input.scope.organizationId,
      connectionId: input.connectionId,
    };
    const target = and(
      scopeWhere(connections, input.scope),
      eq(connections.id, key.connectionId),
    );
    const expected = and(
      target,
      eq(connections.kind, "wordpress"),
      eq(connections.status, "active"),
      eq(connections.configVersion, input.expectedConfigVersion),
      eq(connections.catalogVersion, input.expectedCatalogVersion),
    );
    const byConnection = (table: typeof plugins | typeof types) =>
      and(
        eq(table.organizationId, key.organizationId),
        eq(table.connectionId, key.connectionId),
      );

    try {
      await runBatch((tx) => {
        const current = tx
          .select({ id: connections.id })
          .from(connections)
          .where(expected);
        return [
          // Serialize snapshot refreshes and configuration changes on the connection row.
          tx
            .update(connections)
            .set({ configVersion: connections.configVersion })
            .where(target),
          tx
            .insert(sites)
            .values({
              ...site,
              ...key,
              // A stale connection aborts the whole batch through the NOT NULL constraint.
              connectionId: sql`case when ${exists(current)} then ${key.connectionId} else null end`,
              createdAt: site.updatedAt,
            })
            .onConflictDoUpdate({
              target: [sites.organizationId, sites.connectionId],
              set: site,
            }),
          tx.delete(plugins).where(byConnection(plugins)),
          tx.delete(types).where(byConnection(types)),
          // Individual statements keep D1's per-statement parameter limit independent of site size.
          ...detectedPlugins.map((plugin) =>
            tx.insert(plugins).values({ ...plugin, ...key }),
          ),
          ...contentTypes.map((type) =>
            tx.insert(types).values({ ...type, ...key }),
          ),
        ];
      }, this.injectedDb);
    } catch (error) {
      const connection = await repo.getConnectionForScope(
        input.scope,
        input.connectionId,
      );
      if (
        connection?.kind !== "wordpress" ||
        connection.status !== "active" ||
        connection.configVersion !== input.expectedConfigVersion ||
        connection.catalogVersion !== input.expectedCatalogVersion
      )
        throw new ExternalMcpClientError("PERMISSION_DENIED");
      throw error;
    }
  }

  async listLatestToolReviews(input: ExternalMcpServiceConnectionRef) {
    const {
      db,
      samMcpConnections: connections,
      samMcpToolGrants: grants,
    } = await this.context();
    const reviews = db
      .select({
        toolId: grants.toolId,
        effect: grants.effect,
        schemaFingerprint: grants.schemaFingerprint,
        rank: sql<number>`row_number() over (
        partition by ${grants.toolId}
        order by case when ${grants.revokedAt} is null then 0 else 1 end,
          ${grants.grantedAt} desc, ${grants.id} desc
      )`.as("review_rank"),
      })
      .from(grants)
      .innerJoin(
        connections,
        and(
          eq(grants.organizationId, connections.organizationId),
          eq(grants.connectionId, connections.id),
        ),
      )
      .where(
        and(
          scopeWhere(connections, input.scope),
          eq(connections.id, input.connectionId),
          eq(connections.kind, "wordpress"),
        ),
      )
      .as("wordpress_tool_reviews");
    return db
      .select({
        toolId: reviews.toolId,
        effect: reviews.effect,
        schemaFingerprint: reviews.schemaFingerprint,
      })
      .from(reviews)
      .where(eq(reviews.rank, 1));
  }

  async getSiteSnapshotForScope(
    scope: ExternalMcpScope,
    connectionId: string,
    actorUserId: string,
  ) {
    const [snapshot] = await this.listSiteSnapshotsForScope(
      scope,
      actorUserId,
      connectionId,
    );
    return snapshot ?? null;
  }

  async listSiteSnapshotsForScope(
    scope: ExternalMcpScope,
    actorUserId: string,
    connectionId?: string,
  ) {
    await new SamExternalMcpRepository(this.injectedDb).assertAuthorizedScope(
      scope,
      actorUserId,
    );
    const {
      db,
      samMcpConnections: connections,
      samWordPressSites: sites,
      samWordPressDetectedPlugins: plugins,
      samWordPressContentTypes: types,
    } = await this.context();
    const forSite = (table: typeof plugins | typeof types) =>
      and(
        eq(table.organizationId, sites.organizationId),
        eq(table.connectionId, sites.connectionId),
      );
    const rows = await db
      .select({
        site: sites,
        plugin: plugins,
        type: types,
        endpoint: connections.endpointUrl,
      })
      .from(sites)
      .innerJoin(
        connections,
        and(
          eq(sites.organizationId, connections.organizationId),
          eq(sites.connectionId, connections.id),
        ),
      )
      .leftJoin(plugins, forSite(plugins))
      .leftJoin(types, forSite(types))
      .where(
        and(
          scopeWhere(connections, scope),
          eq(connections.kind, "wordpress"),
          ne(connections.status, "disconnected"),
          connectionId ? eq(connections.id, connectionId) : undefined,
        ),
      )
      .orderBy(sites.connectionId, plugins.pluginSlug, types.postType);
    const bySite = new Map<
      string,
      {
        site: typeof sites.$inferSelect;
        plugins: Map<string, typeof plugins.$inferSelect>;
        types: Map<string, typeof types.$inferSelect>;
      }
    >();
    for (const row of rows) {
      if (getWordPressSiteUrlFromEndpoint(row.endpoint) !== row.site.siteUrl)
        continue;
      let recorded = bySite.get(row.site.connectionId);
      if (!recorded) {
        recorded = { site: row.site, plugins: new Map(), types: new Map() };
        bySite.set(row.site.connectionId, recorded);
      }
      if (row.plugin) recorded.plugins.set(row.plugin.pluginSlug, row.plugin);
      if (row.type) recorded.types.set(row.type.postType, row.type);
    }
    return Array.from(
      bySite,
      ([
        id,
        { site, plugins: detected, types: eligible },
      ]): WordPressSiteSnapshot => {
        const detectedPlugins = [...detected.values()];
        const activePlugins = detectedPlugins.filter((plugin) => plugin.active);
        return {
          connectionId: id,
          ...wordPressSiteSnapshotPublicSchema.parse({
            site,
            detectedPlugins,
            contentTypes: [...eligible.values()],
            seoPluginsSummary: activePlugins.filter(
              (plugin) => plugin.pluginKind === "seo",
            ),
            elementorDetected: activePlugins.some(
              (plugin) => plugin.pluginSlug === "elementor",
            ),
            unsupportedCapabilities: activePlugins.flatMap((plugin) => {
              if (plugin.supportStatus === "ownership_detection_only")
                return [
                  `${plugin.displayName} content inspection beyond ownership`,
                ];
              if (plugin.supportStatus === "detection_only")
                return [`${plugin.displayName} stored SEO metadata`];
              return [];
            }),
          }),
        };
      },
    );
  }
}
