import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const FORBIDDEN_EXTERNAL_RE =
  /(openpagerank\.keywordseverywhere\.com|mangools\.com|serper\.dev|seranking\.com|dataforseo\.com|apify\.com)/i;

async function setupKeywordSerpFixture(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.waitForURL(/\/p\/[^/]+\/?$/, { timeout: 30_000 });
  const projectId = new URL(page.url()).pathname.split("/")[2];
  await page.goto(
    `/p/${projectId}/keywords?q=${encodeURIComponent("عشب صناعي للملاعب")}&loc=2818`,
    { waitUntil: "domcontentloaded" },
  );
  await expect(
    page.getByRole("heading", { name: "Keyword Research", exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  return projectId;
}

test.describe("Open Page Rank Provider UI & Safety", () => {
  test("Settings card loads and displays Open Page Rank governance controls", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1280 });
    const forbidden: string[] = [];
    const pageErrors: string[] = [];
    page.on("request", (req) => {
      if (FORBIDDEN_EXTERNAL_RE.test(req.url())) forbidden.push(req.url());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    const oprCard = page.getByTestId("openpagerank-settings-card");
    await expect(oprCard).toBeVisible({ timeout: 30_000 });
    await expect(oprCard.getByTestId("opr-account-tier")).toBeVisible();
    await expect(oprCard.getByTestId("opr-quota-summary")).toBeVisible();

    const shotDir = process.env.OPR_SCREENSHOT_DIR;
    if (shotDir) {
      await oprCard.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(shotDir, "opr-settings-light.png"),
      });
      await page.evaluate(() =>
        document.documentElement.setAttribute("data-theme", "dark"),
      );
      await page.waitForTimeout(200);
      await page.screenshot({
        path: path.join(shotDir, "opr-settings-dark.png"),
      });
      await page.evaluate(() =>
        document.documentElement.removeAttribute("data-theme"),
      );
    }

    expect(forbidden).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("Keyword Research manual Fetch Domain Authority preserves existing metrics and works across desktop, mobile, and RTL Arabic", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1280 });
    const forbidden: string[] = [];
    const pageErrors: string[] = [];
    page.on("request", (req) => {
      if (FORBIDDEN_EXTERNAL_RE.test(req.url())) forbidden.push(req.url());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await setupKeywordSerpFixture(page);
    const row = page.getByRole("row", { name: /عشب صناعي للملاعب/ }).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.click();

    await expect(page.getByTestId("opr-serp-banner")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("opr-serp-row-metrics")).toHaveCount(0);

    await page.getByTestId("opr-fetch-serp-btn").click();
    const visibleDesktopRow = page
      .locator('[data-testid="opr-serp-row-metrics"]:visible')
      .first();
    await expect(visibleDesktopRow).toBeVisible({ timeout: 15_000 });
    await expect(
      page.locator('[data-testid="opr-serp-release"]:visible').first(),
    ).toContainText("as_of 2026-11-01");

    const shotDir = process.env.OPR_SCREENSHOT_DIR;
    if (shotDir) {
      await visibleDesktopRow.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(shotDir, "opr-kr-serp-desktop.png"),
      });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "SERP Analysis" }).click();
    const visibleMobileRow = page
      .locator('[data-testid="opr-serp-row-metrics"]:visible')
      .first();
    await expect(visibleMobileRow).toBeVisible({ timeout: 15_000 });
    if (shotDir) {
      await visibleMobileRow.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(shotDir, "opr-kr-serp-mobile.png"),
      });
    }

    expect(forbidden).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("Domain Overview Open Page Rank section fetches on-demand history chart and competitor comparison", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1280 });
    const forbidden: string[] = [];
    const pageErrors: string[] = [];
    page.on("request", (req) => {
      if (FORBIDDEN_EXTERNAL_RE.test(req.url())) forbidden.push(req.url());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/p\/[^/]+\/?$/, { timeout: 30_000 });
    const projectId = new URL(page.url()).pathname.split("/")[2];
    await page.goto(`/p/${projectId}/domain?domain=sports-ms.com`, {
      waitUntil: "domcontentloaded",
    });

    const section = page.getByTestId("opr-domain-section");
    await expect(section).toBeVisible({ timeout: 30_000 });
    await expect(section.getByTestId("opr-domain-score")).toHaveCount(0);

    await section
      .getByTestId("opr-domain-competitors-input")
      .fill("turkan-eg.com, grassyardksa.com, blog.sports-ms.com");
    await section.getByTestId("opr-domain-fetch-btn").click();

    await expect(section.getByTestId("opr-domain-score")).toContainText(
      "1.62/10",
      {
        timeout: 15_000,
      },
    );
    await expect(section.getByTestId("opr-history-chart")).toBeVisible();
    await expect(section.getByTestId("opr-competitor-table")).toContainText(
      "missing",
    );

    const shotDir = process.env.OPR_SCREENSHOT_DIR;
    if (shotDir) {
      await section.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(shotDir, "opr-domain-overview.png"),
      });
    }

    expect(forbidden).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
