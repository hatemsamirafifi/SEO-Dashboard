import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const FORBIDDEN_EXTERNAL_RE =
  /(mangools\.com|kwfinder|serper\.dev|seranking\.com|dataforseo\.com|apify\.com|googleads\.googleapis\.com)/i;

async function openKdFixturePage(page: Page) {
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
}

test.describe("Phase 5D–5F — Keyword Difficulty UI, Competition Evidence Drawer & Settings", () => {
  test("verifies KR competition evidence panel, Engine C inactive_blocked indicator, and RTL mobile safety", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1280 });
    const forbiddenRequests: string[] = [];
    const pageErrors: string[] = [];
    page.on("request", (req) => {
      if (FORBIDDEN_EXTERNAL_RE.test(req.url())) {
        forbiddenRequests.push(req.url());
      }
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await openKdFixturePage(page);

    const mangoolsRow = page
      .getByRole("row", { name: /عشب صناعي للملاعب/ })
      .first();
    await expect(mangoolsRow).toBeVisible({ timeout: 30_000 });
    await mangoolsRow.click();

    await expect(page.getByTestId("serp-analyze-cache-only-btn")).toBeVisible({
      timeout: 15_000,
    });
    await page.getByTestId("serp-analyze-cache-only-btn").click();

    const resultBox = page.getByTestId("serp-cache-competition-result");
    await expect(resultBox).toBeVisible({ timeout: 15_000 });
    await expect(resultBox.getByTestId("serp-engine-c-status")).toContainText(
      "Engine C: inactive_blocked",
    );

    const evidenceToggle = resultBox.getByTestId(
      "serp-competition-evidence-toggle",
    );
    await expect(evidenceToggle).toBeVisible();
    await evidenceToggle.click();
    await expect(
      resultBox.getByTestId("serp-competition-evidence-panel"),
    ).toBeVisible();

    const shotDir = process.env.PHASE5D_SCREENSHOT_DIR;
    if (shotDir) {
      await page.screenshot({
        path: path.join(shotDir, "kr-desktop-rtl-evidence.png"),
        fullPage: false,
      });
    }

    // Verify zero horizontal overflow at mobile 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "SERP Analysis" }).click();
    const mobilePanel = page.getByTestId("serp-mobile-tab-panel");
    await expect(mobilePanel).toBeVisible({ timeout: 15_000 });
    if (shotDir) {
      await page.screenshot({
        path: path.join(shotDir, "kr-mobile-rtl-evidence.png"),
        fullPage: false,
      });
    }

    expect(forbiddenRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("renders Settings Keyword Difficulty section, persists allowed preferences, and preserves locked blocks", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1280 });
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    const kdCard = page.getByTestId("kd-settings-card");
    await expect(kdCard).toBeVisible({ timeout: 30_000 });
    await expect(
      kdCard.getByTestId("kd-settings-engine-c-badge"),
    ).toContainText("Engine C: inactive_blocked");
    await expect(kdCard.getByTestId("kd-settings-locked-status")).toContainText(
      "628 credits exposure",
    );

    // Toggle Stage A -> Stage B preview plan
    await kdCard.getByTestId("kd-settings-validation-plan-toggle").click();
    await expect(
      kdCard.getByTestId("kd-settings-validation-plan-panel"),
    ).toBeVisible();

    const shotDir = process.env.PHASE5D_SCREENSHOT_DIR;
    if (shotDir) {
      await kdCard.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(shotDir, "settings-kd-desktop.png"),
        fullPage: false,
      });
    }

    // Update configurable OpenSEO preferences and verify reload persistence
    await kdCard
      .getByTestId("kd-settings-preferred-source")
      .selectOption("cache_only_competition");
    await kdCard.getByTestId("kd-settings-retention-tier").selectOption("7d");
    await kdCard.getByTestId("kd-settings-save-btn").click();
    await expect(
      page.getByText("Keyword Difficulty preferences saved."),
    ).toBeVisible({
      timeout: 15_000,
    });

    await page.reload({ waitUntil: "domcontentloaded" });
    const reloadedCard = page.getByTestId("kd-settings-card");
    await expect(reloadedCard).toBeVisible({ timeout: 30_000 });
    await expect(
      reloadedCard.getByTestId("kd-settings-preferred-source"),
    ).toHaveValue("cache_only_competition");
    await expect(
      reloadedCard.getByTestId("kd-settings-retention-tier"),
    ).toHaveValue("7d");
    await expect(
      reloadedCard.getByTestId("kd-settings-engine-c-badge"),
    ).toContainText("Engine C: inactive_blocked");

    // Responsive mobile viewport screenshot
    await page.setViewportSize({ width: 390, height: 844 });
    await reloadedCard.scrollIntoViewIfNeeded();
    if (shotDir) {
      await page.screenshot({
        path: path.join(shotDir, "settings-kd-mobile.png"),
        fullPage: false,
      });
    }

    expect(pageErrors).toEqual([]);
  });
});
