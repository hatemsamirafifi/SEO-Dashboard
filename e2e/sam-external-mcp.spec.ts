import { expect, test, type Page } from "@playwright/test";

const SECRET_APP_PASSWORD = "wp-app-password-e2e-never-render";

async function getProjectId(page: Page): Promise<string> {
  await page.goto("/");
  await page.waitForURL(/\/p\/([^/]+)\/?$/, { timeout: 30_000 });
  const match = page.url().match(/\/p\/([^/]+)/);
  if (!match) throw new Error(`Could not read project id from ${page.url()}`);
  return match[1];
}

test.describe("SAM External MCP scoped connection UI (Phase 1.1 / 3.1-B)", () => {
  test("isolates project and standalone scopes via MCP Manager, never renders secrets, and keeps disabled egress banner truthful", async ({
    page,
  }) => {
    const projectId = await getProjectId(page);
    await page.goto(`/p/${projectId}/settings#external-mcp`);

    const summary = page.locator("#external-mcp");
    await expect(summary).toBeVisible({ timeout: 30_000 });
    await expect(
      summary.getByText(/External MCP & WordPress \(Project-scoped\)/),
    ).toBeVisible();
    await expect(summary.getByText("Gateway disabled")).toBeVisible();
    await summary.getByRole("link", { name: /Open MCP Manager/i }).click();
    await page.waitForURL(new RegExp(`/p/${projectId}/sam/mcp`), {
      timeout: 30_000,
    });

    await expect(
      page.getByText(/Outbound external MCP execution is currently/),
    ).toBeVisible();
    await page.getByRole("button", { name: "Servers", exact: true }).click();

    const connectionName = "E2E Project WP Fixture";
    const addBtn = page.getByRole("button", { name: /Add MCP Server/i });
    if ((await page.getByLabel("Connection name").count()) === 0) {
      await addBtn.click();
    }
    await page.getByLabel("Connection name").fill(connectionName);
    await page
      .getByLabel("HTTPS MCP endpoint")
      .fill("https://example.com/wp-json/mcp/mcp-adapter-default-server");
    await page.locator('[id$="-auth"]').selectOption("basic_app_password");
    await page.locator('[id$="-username"]').fill("openseo-reader-e2e");
    await page.locator('[id$="-app-password"]').fill(SECRET_APP_PASSWORD);
    await page.getByRole("button", { name: "Save connection" }).click();

    await expect(
      page.getByText(new RegExp(`Saved "${connectionName}"`)),
    ).toBeVisible({ timeout: 15_000 });

    await page.reload();
    const card = page.locator("article", { hasText: connectionName });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByText("analysis_only")).toBeVisible();
    await expect(card.getByText("configured")).toBeVisible();
    await expect(
      card.locator('[dir="ltr"]', {
        hasText: "https://example.com/wp-json/mcp/mcp-adapter-default-server",
      }),
    ).toBeVisible();

    expect(await page.content()).not.toContain(SECRET_APP_PASSWORD);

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

    // Navigate to Standalone /sam/mcp and verify scope isolation.
    await page.goto("/sam/mcp?scope=standalone&section=servers");
    await expect(
      page.getByRole("heading", { name: "Universal MCP Management Center" }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(connectionName)).toHaveCount(0);

    // Clean up project connection via Disconnect + Delete.
    await page.goto(`/p/${projectId}/sam/mcp?section=servers`);
    const reloadedCard = page.locator("article", { hasText: connectionName });
    await expect(reloadedCard).toBeVisible({ timeout: 30_000 });
    await reloadedCard.getByRole("button", { name: "Disconnect" }).click();
    await expect(reloadedCard.getByText("disconnected")).toBeVisible({
      timeout: 15_000,
    });
    await reloadedCard.getByRole("button", { name: "Delete" }).click();
    await reloadedCard
      .getByLabel(`Confirm delete ${connectionName}`)
      .fill(connectionName);
    await reloadedCard.getByRole("button", { name: "Confirm delete" }).click();
    await expect(
      page.getByText(new RegExp(`Deleted "${connectionName}"`)),
    ).toBeVisible({ timeout: 15_000 });
  });
});
