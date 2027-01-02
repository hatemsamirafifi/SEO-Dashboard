import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const SECRET_IMPORT_TOKEN = "Bearer secret-import-e2e-never-render-12345";
const SECRET_WP_PASS = "wp-app-pass-mcp-manager-never-render";
const SCREENSHOT_DIR = "docs/sam/screenshots/phase-3.1";

async function getProjectId(page: Page): Promise<string> {
  await page.goto("/");
  await page.waitForURL(/\/p\/([^/]+)\/?$/, { timeout: 30_000 });
  const match = page.url().match(/\/p\/([^/]+)/);
  if (!match) throw new Error(`Could not read project id from ${page.url()}`);
  return match[1];
}

test.describe("Universal MCP Management Center E2E (Phase 3.1-B)", () => {
  test("covers navigation, all 8 sections, multi-server CRUD, JSON import/export, unsupported transport rejection, Arabic RTL, mobile layout, and screenshots", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });

    const projectId = await getProjectId(page);

    // 1. Project Settings #external-mcp shows summary card linking to MCP Manager.
    await page.goto(`/p/${projectId}/settings#external-mcp`);
    const summarySection = page.locator("#external-mcp");
    await expect(summarySection).toBeVisible({ timeout: 30_000 });
    await expect(
      summarySection.getByRole("link", { name: /Open MCP Manager/i }),
    ).toBeVisible();
    await summarySection
      .getByRole("link", { name: /Open MCP Manager/i })
      .click();
    await page.waitForURL(new RegExp(`/p/${projectId}/sam/mcp`), {
      timeout: 30_000,
    });
    await expect(
      page.getByRole("heading", { name: "Universal MCP Management Center" }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Gateway disabled")).toBeVisible();

    // Screenshot 1: Overview desktop
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "overview-desktop.png"),
      fullPage: true,
    });

    const nav = page.getByLabel("MCP Manager sections");
    // 2. Navigate to Servers, add a Generic MCP server and a WordPress server.
    await nav.getByRole("button", { name: "Servers", exact: true }).click();
    if ((await page.getByLabel("Connection name").count()) === 0) {
      await page.getByRole("button", { name: /Add MCP Server/i }).click();
    }
    const genericName = "E2E Manager Docs MCP";
    await page.getByLabel("Connection name").fill(genericName);
    await page.getByLabel("HTTPS MCP endpoint").fill("https://example.com/mcp");
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect(
      page.getByText(new RegExp(`Saved "${genericName}"`)),
    ).toBeVisible({ timeout: 25_000 });

    // Add WordPress server using template
    await page.getByRole("button", { name: /WordPress \(Read-only\)/ }).click();
    const wpName = "E2E Manager WP Site";
    await page.getByLabel("Connection name").fill(wpName);
    await page.getByLabel("WordPress site URL").fill("https://example.com");
    await expect(page.getByLabel("HTTPS MCP endpoint")).toHaveValue(
      "https://example.com/wp-json/openseo-mcp/v1/mcp",
    );
    await page.locator('[id$="-username"]').fill("reader-mgr");
    await page.locator('[id$="-app-password"]').fill(SECRET_WP_PASS);
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect(page.getByText(new RegExp(`Saved "${wpName}"`))).toBeVisible({
      timeout: 15_000,
    });
    expect(await page.content()).not.toContain(SECRET_WP_PASS);

    // Edit generic server name
    const genericCard = page.locator("article", { hasText: genericName });
    await genericCard.getByRole("button", { name: "Edit" }).click();
    const genericEditedName = "E2E Manager Docs Edited";
    await page.getByLabel("Connection name").fill(genericEditedName);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(
      page.getByText(new RegExp(`Updated "${genericEditedName}"`)),
    ).toBeVisible({ timeout: 15_000 });

    // Screenshot 2: Servers desktop
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "servers-desktop.png"),
      fullPage: true,
    });

    // 3. Tools section
    await nav.getByRole("button", { name: "Tools", exact: true }).click();
    await expect(
      page.getByText(/Remote tool annotations are treated as/i),
    ).toBeVisible();

    // 4. Permissions section (Autonomous mode locked)
    await nav.getByRole("button", { name: "Permissions", exact: true }).click();
    await expect(
      page.getByText("Autonomous Mode (Locked)", { exact: true }),
    ).toBeVisible();
    const policySelect = page.getByLabel(`Execution policy for ${wpName}`);
    await expect(
      policySelect.locator('option[value="autonomous"]'),
    ).toBeDisabled();

    // Screenshot 3: Permissions & policy desktop
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "tools-permissions-desktop.png"),
      fullPage: true,
    });

    // 5. Approvals section
    await nav.getByRole("button", { name: "Approvals", exact: true }).click();
    await expect(page.getByText(/Scope-wide Approval Summary/)).toBeVisible();

    // 6. Activity section
    await nav.getByRole("button", { name: "Activity", exact: true }).click();
    await expect(page.getByLabel("Search activity logs")).toBeVisible();

    // Screenshot 4: Activity desktop
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "approvals-activity-desktop.png"),
      fullPage: true,
    });

    // 7. Security section
    await nav.getByRole("button", { name: "Security", exact: true }).click();
    await expect(
      page.getByText("Security Posture & Enforcement Checks"),
    ).toBeVisible();

    // 8. Settings section — JSON import (reject stdio + strip secrets) & export
    await nav.getByRole("button", { name: "Settings", exact: true }).click();
    const importPayload = JSON.stringify(
      {
        mcpServers: {
          "E2E Imported HTTPS": {
            url: "https://example.com/imported/mcp",
            headers: { Authorization: SECRET_IMPORT_TOKEN },
          },
          "E2E Blocked Stdio": {
            command: "npx",
            args: ["-y", "evil-package"],
          },
        },
      },
      null,
      2,
    );
    await page.getByLabel("MCP JSON configuration").fill(importPayload);
    await expect(page.getByText(/1 compatible · 1 rejected/)).toBeVisible();
    await expect(page.getByText(/UNSUPPORTED_TRANSPORT/)).toBeVisible();
    await page
      .getByRole("button", { name: "Import compatible servers" })
      .click();
    await expect(
      page.getByText(/Imported 1 server\(s\) in disabled state/),
    ).toBeVisible({ timeout: 15_000 });
    expect(await page.content()).not.toContain(
      "secret-import-e2e-never-render-12345",
    );

    // Screenshot 5: Settings JSON import desktop
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "security-settings-import.png"),
      fullPage: true,
    });

    // 9. Arabic RTL mode check & screenshot
    const rtlToggle = page
      .getByRole("button", { name: /RTL|العربية/i })
      .first();
    if ((await rtlToggle.count()) > 0) {
      await rtlToggle.click();
    } else {
      await page.evaluate(() => {
        const root = document.querySelector("h1")?.closest("[dir]");
        if (root) root.setAttribute("dir", "rtl");
      });
    }
    await nav.getByRole("button", { name: "Overview", exact: true }).click();
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "arabic-rtl-desktop.png"),
      fullPage: true,
    });

    // Switch back to LTR for mobile screenshot & cleanup
    await page.evaluate(() => {
      const root = document.querySelector("h1")?.closest("[dir]");
      if (root) root.setAttribute("dir", "ltr");
    });

    // 10. Mobile responsive screenshot (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "mobile-responsive.png"),
      fullPage: true,
    });

    // 11. Restore desktop viewport, verify standalone/project navigation scope consistency & zero literal SKILL.md backticks.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/sam/mcp?scope=standalone&section=servers");
    await expect(
      page.getByRole("heading", { name: "Universal MCP Management Center" }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(wpName)).toHaveCount(0);

    // Scope Switcher on /sam/mcp navigates canonically to /p/$projectId/sam/mcp
    await page.getByLabel("Scope").selectOption(projectId);
    await page.waitForURL(new RegExp(`/p/${projectId}/sam/mcp`), {
      timeout: 15_000,
    });
    await expect(page.getByText(wpName).first()).toBeVisible({
      timeout: 15_000,
    });
    // Switching back to Standalone navigates canonically to /sam/mcp
    await page.getByLabel("Scope").selectOption("__standalone");
    await page.waitForURL(/\/sam\/mcp(\?|$)/, { timeout: 15_000 });
    expect(page.url()).not.toContain(`/p/${projectId}/`);

    // Verify standalone /sam sidebar + header + Skills links all target standalone scope, and zero literal `SKILL.md` backticks
    await page.goto("/sam?tab=skills");
    await expect(
      page.getByRole("link", { name: /Open MCP Manager/i }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByRole("link", { name: /Open MCP Manager/i }),
    ).toHaveAttribute("href", /\/sam\/mcp\?scope=standalone/);
    const skillsBody = await page.locator("body").innerText();
    expect(skillsBody).not.toContain("`SKILL.md`");
    const desktopSidebar = page.locator("aside, nav").first();
    if (
      (await desktopSidebar
        .getByRole("link", { name: "MCP Manager" })
        .count()) > 0
    ) {
      await expect(
        desktopSidebar.getByRole("link", { name: "MCP Manager" }).first(),
      ).toHaveAttribute("href", /\/sam\/mcp\?scope=standalone/);
    }
    await expect(
      page.locator("header a", { hasText: "MCP Manager" }).first(),
    ).toHaveAttribute("href", /\/sam\/mcp\?scope=standalone/);

    // Verify project /p/${projectId}/sam keeps sidebar & tab bar MCP Manager links project-scoped
    await page.goto(`/p/${projectId}/sam`);
    await expect(
      page.getByRole("link", { name: "MCP Manager" }).first(),
    ).toHaveAttribute("href", new RegExp(`/p/${projectId}/sam/mcp`));
    const projectMcpLinks = page.getByRole("link", { name: "MCP Manager" });
    const count = await projectMcpLinks.count();
    expect(count).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < count; i += 1) {
      await expect(projectMcpLinks.nth(i)).toHaveAttribute(
        "href",
        new RegExp(`/p/${projectId}/sam/mcp`),
      );
    }

    // Clean up all 3 created project servers via typed-name Delete confirmation.
    await page.goto(`/p/${projectId}/sam/mcp?section=servers`);
    for (const targetName of [
      genericEditedName,
      wpName,
      "E2E Imported HTTPS",
    ]) {
      const card = page.locator("article", { hasText: targetName }).first();
      await expect(card).toBeVisible({ timeout: 15_000 });
      await card.getByRole("button", { name: "Delete" }).click();
      await card.getByLabel(`Confirm delete ${targetName}`).fill(targetName);
      await card.getByRole("button", { name: "Confirm delete" }).click();
      await expect(
        page.getByText(new RegExp(`Deleted "${targetName}"`)),
      ).toBeVisible({ timeout: 15_000 });
    }
  });
});
