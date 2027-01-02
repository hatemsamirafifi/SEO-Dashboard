import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  now,
  ownerScope,
  projectScope,
} from "../mcp/samExternalMcpTestFixtures";
import { computeWordPressSiteIdentityHash } from "./SamWordPressRepository";
import { createWordPressTestDb, wpRef } from "./samWordPressTestFixtures";
import type { SamWordPressRepository } from "./SamWordPressRepository";

type Snapshot = Parameters<
  SamWordPressRepository["saveVerifiedSiteSnapshot"]
>[0]["snapshot"];
const identity = {
  siteUrl: "https://wp.example/blog",
  homeUrl: "https://wp.example",
  blogId: 7,
  isMultisite: true,
};
const plugin = {
  pluginSlug: "wordpress-seo",
  pluginKind: "seo",
  displayName: "Yoast SEO",
  version: "19",
  active: true,
  supportStatus: "supported_read",
  updatedAt: now,
} satisfies Snapshot["detectedPlugins"][number];
const contentType = {
  postType: "post",
  label: "مقالات",
  public: true,
  readable: true,
  updatedAt: now,
};
const snapshot = {
  site: {
    ...identity,
    isSubdirectoryInstall: true,
    siteName: "مدونة عربية",
    wpVersion: "6.9.1",
    phpVersion: "8.3.0",
    mcpAdapterVersion: null,
    companionVersion: "1.0.0",
    contractVersion: "1.0.0",
    locale: "ar",
    timezone: "Africa/Cairo",
    activeThemeName: null,
    activeThemeStylesheet: null,
    activeThemeVersion: null,
    readPublicGranted: true,
    readPrivateGranted: false,
    writeCreateDraftGranted: false,
    writeEditDraftGranted: false,
    writeEditDraftSeoGranted: false,
    siteIdentityHash: "hash",
    lastVerifiedAt: now,
    updatedAt: now,
  },
  detectedPlugins: [plugin],
  contentTypes: [contentType],
} satisfies Snapshot;

describe("WordPress snapshot persistence", () => {
  let fixture: Awaited<ReturnType<typeof createWordPressTestDb>>;
  beforeEach(async () => {
    fixture = await createWordPressTestDb();
  });
  afterEach(() => fixture.client.close());

  async function save(ref = wpRef, rows = snapshot) {
    const connection = await fixture.repo.getConnectionForScope(
      ref.scope,
      ref.connectionId,
    );
    if (!connection) throw new Error("Fixture connection missing");
    return fixture.snapshots.saveVerifiedSiteSnapshot({
      ...ref,
      expectedConfigVersion: connection.configVersion,
      expectedCatalogVersion: connection.catalogVersion,
      snapshot: rows,
    });
  }

  it("applies migration 0086 and cascades all three composite FKs", async () => {
    await fixture.connect();
    await save();
    for (const table of [
      "sam_wordpress_sites",
      "sam_wordpress_detected_plugins",
      "sam_wordpress_content_types",
    ]) {
      await expect(
        fixture.client.execute(`UPDATE ${table} SET organization_id = 'org-b'`),
      ).rejects.toThrow(/FOREIGN KEY/i);
      const foreignKeys = await fixture.client.execute(
        `PRAGMA foreign_key_list(${table})`,
      );
      expect(foreignKeys.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            from: "organization_id",
            to: "organization_id",
            on_delete: "CASCADE",
          }),
          expect.objectContaining({
            from: "connection_id",
            to: "id",
            on_delete: "CASCADE",
          }),
        ]),
      );
    }
    await fixture.client.execute({
      sql: "DELETE FROM sam_mcp_connections WHERE id = ?",
      args: [wpRef.connectionId],
    });
    const count = await fixture.client.execute(`SELECT
      (SELECT count(*) FROM sam_wordpress_sites) AS sites,
      (SELECT count(*) FROM sam_wordpress_detected_plugins) AS plugins,
      (SELECT count(*) FROM sam_wordpress_content_types) AS types`);
    expect(count.rows).toMatchObject([{ sites: 0, plugins: 0, types: 0 }]);
  });

  it("replaces stale children, preserves createdAt, and rolls back a partial write", async () => {
    await fixture.connect();
    await save();
    const updated = { ...contentType, postType: "page", label: "صفحات" };
    const later = "2027-01-02T00:00:00.000Z";
    await save(wpRef, {
      site: { ...snapshot.site, updatedAt: later, lastVerifiedAt: later },
      detectedPlugins: [],
      contentTypes: [updated],
    });
    const get = () =>
      fixture.snapshots.getSiteSnapshotForScope(
        projectScope,
        wpRef.connectionId,
        "owner-a",
      );
    const verified = await get();
    expect(verified).toMatchObject({
      site: { createdAt: now, lastVerifiedAt: later },
      detectedPlugins: [],
      contentTypes: [updated],
    });
    await expect(
      save(wpRef, { ...snapshot, detectedPlugins: [plugin, plugin] }),
    ).rejects.toThrow(/UNIQUE/i);
    expect(await get()).toEqual(verified);
  });

  it("isolates other projects, organizations, and standalone owners", async () => {
    const standaloneRef = {
      ...wpRef,
      scope: ownerScope,
      connectionId: "owner-blog",
    };
    await fixture.connect();
    await fixture.connect(standaloneRef);
    await save();
    const repo = fixture.snapshots;
    const anotherProject = { ...projectScope, projectId: "project-a2" };
    const anotherOrganization = {
      organizationId: "org-b",
      projectId: "project-b",
    };
    expect(
      await repo.getSiteSnapshotForScope(
        anotherProject,
        wpRef.connectionId,
        "owner-a",
      ),
    ).toBeNull();
    expect(
      await repo.listSiteSnapshotsForScope(anotherOrganization, "owner-b"),
    ).toEqual([]);
    expect(await repo.listSiteSnapshotsForScope(ownerScope, "owner-a")).toEqual(
      [],
    );
    await expect(
      repo.listSiteSnapshotsForScope(ownerScope, "member-a"),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      repo.listSiteSnapshotsForScope(projectScope, "owner-b"),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const standalone = await fixture.repo.getConnectionForScope(
      ownerScope,
      standaloneRef.connectionId,
    );
    if (!standalone) throw new Error("Fixture connection missing");
    await repo.saveVerifiedSiteSnapshot({
      ...standaloneRef,
      expectedConfigVersion: standalone.configVersion,
      expectedCatalogVersion: standalone.catalogVersion,
      snapshot,
    });
    expect(
      (await repo.listSiteSnapshotsForScope(ownerScope, "owner-a")).map(
        (site) => site.connectionId,
      ),
    ).toEqual(["owner-blog"]);
    expect(
      (await repo.listSiteSnapshotsForScope(projectScope, "owner-a")).map(
        (site) => site.connectionId,
      ),
    ).toEqual(["wp-blog"]);
  });

  it("aborts a snapshot save when the connection configuration changed", async () => {
    const previous = await fixture.connect();
    await save();
    await fixture.repo.setConnectionEnabled({ ...wpRef, enabled: false, now });
    await expect(
      fixture.snapshots.saveVerifiedSiteSnapshot({
        ...wpRef,
        expectedConfigVersion: previous.configVersion,
        expectedCatalogVersion: previous.catalogVersion,
        snapshot: { ...snapshot, contentTypes: [], detectedPlugins: [] },
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const data = await fixture.snapshots.getSiteSnapshotForScope(
      projectScope,
      wpRef.connectionId,
      "owner-a",
    );
    expect(data?.detectedPlugins).toEqual([plugin]);
  });

  it("hashes a canonical identity tuple and distinguishes different blog IDs", async () => {
    const hash = await computeWordPressSiteIdentityHash(identity);
    expect(hash).toMatch(/^[a-f\d]{64}$/);
    expect(
      await computeWordPressSiteIdentityHash({
        ...identity,
        siteUrl: "https://WP.example:443/blog/",
      }),
    ).toBe(hash);
    expect(
      await computeWordPressSiteIdentityHash({ ...identity, blogId: 8 }),
    ).not.toBe(hash);
  });
});
