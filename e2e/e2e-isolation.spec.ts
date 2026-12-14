import { expect, test } from "@playwright/test";

/**
 * E2E runtime isolation proof.
 *
 * The Playwright suite must run against a disposable D1/R2 state. The active
 * local database contains a real connected project (`SMS` / sports-ms.com,
 * id 367587e1-0c77-4d58-a2f8-7d7a171adfcb). If E2E ever reads that state, the
 * auto-created project below would be replaced by it and the disconnected-state
 * specs would fail. Assert the opposite explicitly.
 */
const ACTIVE_PROJECT_ID = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
const ACTIVE_PROJECT_DOMAIN = "sports-ms.com";

test.describe("E2E runtime isolation", () => {
  test("uses a disposable project and never the active sports-ms.com project", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForURL(/\/p\/([^/]+)\/?$/, { timeout: 30_000 });

    const projectId = new URL(page.url()).pathname.split("/")[2];
    expect(projectId).toBeTruthy();
    expect(projectId).not.toBe(ACTIVE_PROJECT_ID);

    await page.goto("/projects");
    await expect(
      page.getByRole("heading", { name: "Projects", exact: true }),
    ).toBeVisible({ timeout: 30_000 });

    // The disposable database is freshly migrated: local_noauth auto-creates
    // one domain-less project and nothing from the active workspace leaks in.
    await expect(page.getByText("No domain set").first()).toBeVisible();
    await expect(page.getByText(ACTIVE_PROJECT_DOMAIN)).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: new RegExp(ACTIVE_PROJECT_ID) }),
    ).toHaveCount(0);
  });
});
