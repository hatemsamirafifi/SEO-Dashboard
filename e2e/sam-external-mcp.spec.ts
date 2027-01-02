import { expect, test, type Page } from "@playwright/test";

const SECRET_APP_PASSWORD = "wp-app-password-e2e-never-render";

async function getProjectId(page: Page): Promise<string> {
  await page.goto("/");
  await page.waitForURL(/\/p\/([^/]+)\/?$/, { timeout: 30_000 });
  const match = page.url().match(/\/p\/([^/]+)/);
  if (!match) throw new Error(`Could not read project id from ${page.url()}`);
  return match[1];
}

test.describe("SAM External MCP scoped connection UI (Phase 1.1)", () => {
  test("isolates project and standalone scopes, never renders secrets, and keeps disabled egress banner truthful", async ({
    page,
  }) => {
    const projectId = await getProjectId(page);
    await page.goto(`/p/${projectId}/settings#external-mcp`);

    const panel = page.locator("#external-mcp");
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(
      panel.getByText("External MCP Connections (Project-scoped)"),
    ).toBeVisible();
    await expect(panel.getByText("Read-only", { exact: true })).toBeVisible();
    await expect(
      panel.getByText(/Outbound external MCP execution is currently/),
    ).toBeVisible();
    await expect(panel.getByText("disabled").first()).toBeVisible();

    const connectionName = "E2E Project WP Fixture";
    await panel.getByPlaceholder("e.g. Docs MCP server").fill(connectionName);
    await panel
      .getByPlaceholder("https://mcp.example.com/mcp")
      .fill("https://example.com/wp-json/mcp/mcp-adapter-default-server");
    await panel
      .locator("#create-project-auth")
      .selectOption("basic_app_password");
    await panel.locator("#create-project-username").fill("openseo-reader-e2e");
    await panel
      .locator("#create-project-app-password")
      .fill(SECRET_APP_PASSWORD);
    await panel.getByRole("button", { name: "Add connection" }).click();

    // Check either persisted success OR honest DNS/egress block if offline.
    const savedNotice = panel.getByText(
      new RegExp(`Saved "${connectionName}"`),
    );
    await expect(savedNotice).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByText(connectionName).first()).toBeVisible();

    // Reload to confirm real D1 persistence.
    await page.reload();
    await expect(panel.getByText(connectionName).first()).toBeVisible({
      timeout: 30_000,
    });
    const card = panel.locator("article", { hasText: connectionName });
    await expect(card.getByText("analysis_only")).toBeVisible();
    await expect(card.getByText("disabled")).toBeVisible();
    await expect(
      card.locator('[dir="ltr"]', {
        hasText: "https://example.com/wp-json/mcp/mcp-adapter-default-server",
      }),
    ).toBeVisible();

    // Secrets must NEVER appear anywhere in DOM/HTML.
    expect(await page.content()).not.toContain(SECRET_APP_PASSWORD);

    // Open Tools, Activity, and Rotate drawers cleanly.
    await card.getByRole("button", { name: "Tools" }).click();
    await expect(card.getByText(/Default-deny review/)).toBeVisible();
    await card.getByRole("button", { name: "Activity" }).click();
    await expect(
      card.getByText(/No recorded operations yet\.|execution_/),
    ).toBeVisible();
    await card.getByRole("button", { name: "Rotate" }).click();
    await expect(
      card.getByRole("button", { name: "Revoke stored credentials" }),
    ).toBeVisible();

    // Navigate to Standalone /sam Skills & MCP tab and verify scope isolation.
    await page.goto("/sam");
    await page.getByRole("button", { name: "Skills & MCP" }).click();
    await expect(
      page.getByText("External MCP Connections (Standalone owner)"),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(connectionName)).toHaveCount(0);

    // Clean up project connection via Disconnect button.
    await page.goto(`/p/${projectId}/settings#external-mcp`);
    const reloadedCard = page.locator("#external-mcp article", {
      hasText: connectionName,
    });
    await expect(reloadedCard).toBeVisible({ timeout: 30_000 });
    await reloadedCard.getByRole("button", { name: "Disconnect" }).click();
    await expect(reloadedCard.getByText("disconnected")).toBeVisible({
      timeout: 15_000,
    });
  });
});
