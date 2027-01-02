import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";

type FixtureMeta = {
  siteUrl: string;
  username: string;
  appPassword: string;
  controlUrl: string;
};

const metaFile = process.env.OPENSEO_E2E_WP_META_FILE?.trim();
const hasFixture =
  process.env.OPENSEO_E2E_WP_FIXTURE === "1" && Boolean(metaFile);

async function getProjectId(page: Page): Promise<string> {
  await page.goto("/");
  await page.waitForURL(/\/p\/([^/]+)\/?$/, { timeout: 30_000 });
  const match = page.url().match(/\/p\/([^/]+)/);
  if (!match) throw new Error(`Could not read project id from ${page.url()}`);
  return match[1];
}

test.describe("SAM WordPress Companion read-only onboarding & E2E (Phase 2)", () => {
  test.skip(
    !hasFixture,
    "Requires OPENSEO_E2E_WP_FIXTURE=1 and OPENSEO_E2E_WP_META_FILE.",
  );

  test("onboards WordPress through pinned gateway, confirms site identity, reads EN/AR & Elementor, isolates scopes, and fails closed on gateway outage", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const meta = JSON.parse(fs.readFileSync(metaFile!, "utf8")) as FixtureMeta;
    const projectId = await getProjectId(page);
    await page.goto(`/p/${projectId}/settings#external-mcp`);
    const summary = page.locator("#external-mcp");
    await expect(summary).toBeVisible({ timeout: 30_000 });
    await summary.getByRole("link", { name: /Open MCP Manager/i }).click();
    await page.waitForURL(new RegExp(`/p/${projectId}/sam/mcp`), {
      timeout: 30_000,
    });
    await page.getByRole("button", { name: "Servers", exact: true }).click();
    const panel = page.locator("main");

    // Switch to WordPress Companion mode and verify endpoint builder
    if ((await panel.getByLabel("Connection type").count()) === 0) {
      await page.getByRole("button", { name: /Add MCP Server/i }).click();
    }
    await panel.getByLabel("Connection type").selectOption("wordpress");

    const connectionName = "E2E WP Site A";
    await panel.getByLabel("Connection name").fill(connectionName);
    await panel.getByLabel("WordPress site URL").fill(meta.siteUrl);

    // Check plain permalink builder switches endpoint cleanly
    await panel.getByLabel("Permalink mode").selectOption("plain");
    await expect(panel.getByLabel("HTTPS MCP endpoint")).toHaveValue(
      `${meta.siteUrl}/?rest_route=/openseo-mcp/v1/mcp`,
    );
    await panel.getByLabel("Permalink mode").selectOption("pretty");
    await expect(panel.getByLabel("HTTPS MCP endpoint")).toHaveValue(
      `${meta.siteUrl}/wp-json/openseo-mcp/v1/mcp`,
    );

    await panel.locator('[id$="-username"]').fill(meta.username);
    await panel.locator('[id$="-app-password"]').fill(meta.appPassword);
    await panel.getByRole("button", { name: "Save connection" }).click();

    await expect(
      panel.getByText(new RegExp(`Saved "${connectionName}"`)),
    ).toBeVisible({ timeout: 15_000 });

    // Reload to confirm real D1 persistence and zero secret leakage in DOM
    await page.reload();
    await page.getByRole("button", { name: "Servers", exact: true }).click();
    const card = panel.locator("article", { hasText: connectionName });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByText("WordPress", { exact: true })).toBeVisible();
    expect(await page.content()).not.toContain(meta.appPassword);

    // Test connection + refresh catalog through the REAL pinned gateway
    await card.getByRole("button", { name: "Test" }).click();
    await expect(
      panel.getByText(
        new RegExp(`${connectionName}: connected \\(9 tool\\(s\\)\\)`),
      ),
    ).toBeVisible({ timeout: 20_000 });

    await card.getByRole("button", { name: "Refresh" }).click();
    await expect(
      panel.getByText(
        new RegExp(
          `${connectionName}: catalog v\\d+ refreshed \\(9 tool\\(s\\)\\)`,
        ),
      ),
    ).toBeVisible({ timeout: 20_000 });

    // Open Tools drawer and explicitly grant read access to key abilities
    await card.getByRole("button", { name: "Tools" }).click();
    for (const toolName of [
      "openseo-get-site-identity",
      "openseo-list-content",
      "openseo-get-seo-metadata",
      "openseo-inspect-builder",
    ]) {
      const row = card
        .locator("div.flex.flex-wrap.items-start.justify-between")
        .filter({ has: page.locator("code", { hasText: toolName }) });
      await expect(row.getByText("ungranted")).toBeVisible({ timeout: 10_000 });
      await row.getByRole("button", { name: "Allow read" }).click();
      await expect(row.getByText("allow_read")).toBeVisible({
        timeout: 10_000,
      });
    }

    // Enable connection (still analysis_only!)
    await card.getByRole("button", { name: "Enable" }).click();
    await expect(card.getByText("connected", { exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // Open WordPress details drawer and verify site identity
    await card.getByRole("button", { name: "WordPress details" }).click();
    await card.getByRole("button", { name: "Verify site identity" }).click();
    await expect(
      card.getByText("WordPress site identity verified."),
    ).toBeVisible({ timeout: 20_000 });
    await expect(card.getByText("E2E Companion Site A")).toBeVisible();
    await expect(card.getByText("Yoast SEO")).toBeVisible();
    await expect(
      card.getByText(
        "Elementor support is limited to detecting content ownership.",
      ),
    ).toBeVisible();

    // Read-only preview: List posts (EN + Arabic RTL)
    await card.getByText("Read-only inspection preview").click();
    await card.getByRole("button", { name: "Run preview" }).click();
    await expect(card.getByText("E2E English Gutenberg Guide")).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      card.getByText("دليل تحسين محركات البحث للموقع"),
    ).toBeVisible();

    // Read-only preview: SEO metadata (Yoast + Arabic)
    await card.getByLabel("Read ability").selectOption("get_seo_metadata");
    await card.getByLabel("Post ID").fill("6");
    await card.getByRole("button", { name: "Run preview" }).click();
    await expect(card.getByText("E2E Yoast Title | دليل السيو")).toBeVisible({
      timeout: 15_000,
    });

    // Read-only preview: Elementor builder ownership
    await card.getByLabel("Read ability").selectOption("inspect_builder");
    await card.getByLabel("Post ID").fill("10");
    await card.getByRole("button", { name: "Run preview" }).click();
    await expect(
      card.getByText(
        "Elementor owns this layout. Generic content editing could damage it.",
      ),
    ).toBeVisible({ timeout: 15_000 });

    // Cross-project / Standalone scope isolation
    await page.goto("/sam/mcp?scope=standalone&section=servers");
    await expect(
      page.getByRole("heading", { name: "Universal MCP Management Center" }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(connectionName)).toHaveCount(0);

    // Return to MCP Manager, stop the pinned gateway, and confirm fail-closed behavior
    await page.goto(`/p/${projectId}/sam/mcp?section=servers`);
    const reloadedCard = panel.locator("article", { hasText: connectionName });
    await expect(reloadedCard).toBeVisible({ timeout: 30_000 });

    const stopRes = await fetch(`${meta.controlUrl}/stop-gateway`, {
      method: "POST",
    });
    expect(stopRes.ok).toBe(true);

    await reloadedCard.getByRole("button", { name: "Test" }).click();
    await expect(
      panel.getByText(
        new RegExp(`${connectionName}:.*(error|blocked|unavailable)`, "i"),
      ),
    ).toBeVisible({ timeout: 15_000 });

    // Revoke credentials and disconnect cleanly
    await reloadedCard.getByRole("button", { name: "Rotate" }).click();
    await reloadedCard
      .getByRole("button", { name: "Revoke stored credentials" })
      .click();
    await expect(
      panel.getByText(
        new RegExp(`${connectionName}: active credentials revoked`),
      ),
    ).toBeVisible({ timeout: 15_000 });

    await reloadedCard.getByRole("button", { name: "Disconnect" }).click();
    await expect(reloadedCard.getByText("disconnected")).toBeVisible({
      timeout: 15_000,
    });
  });
});
