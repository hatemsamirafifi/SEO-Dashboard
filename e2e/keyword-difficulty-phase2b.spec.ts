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

test.describe("Hybrid KD Phase 2B Browser Verification (Isolated Fixtures)", () => {
  test("verifies KD source labels, 0 vs null, Stale, tooltip, RefDom, Intent, SERP features, Cache-Only Competition, and Calculate KD modal on desktop with 0 external requests", async ({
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

    // 1. Mangools + Stale + evidence coverage tooltip
    const mangoolsRow = page
      .getByRole("row", { name: /عشب صناعي للملاعب/ })
      .first();
    await expect(mangoolsRow).toBeVisible({ timeout: 30_000 });
    const mangoolsBadge = mangoolsRow.getByTestId("keyword-kd-source");
    await expect(mangoolsBadge).toContainText("Mangools");
    await expect(mangoolsRow.getByText("Stale")).toBeVisible();
    await expect(
      mangoolsRow.locator('[title*="SERP Evidence: partial"]').first(),
    ).toBeVisible();

    // 2. Historical DataForSEO (never mislabeled SE Ranking)
    const dfsRow = page.getByRole("row", { name: /تركيب عشب صناعي/ });
    await expect(dfsRow.getByTestId("keyword-kd-source")).toContainText(
      "DataForSEO — Historical",
    );
    await expect(dfsRow.getByTestId("keyword-kd-source")).not.toContainText(
      "SE Ranking",
    );

    // 3. SE Ranking
    const srRow = page.getByRole("row", { name: /اسعار النجيل الصناعي/ });
    await expect(srRow.getByTestId("keyword-kd-source")).toContainText(
      "SE Ranking",
    );

    // 4. Unknown Source (never mislabeled SE Ranking)
    const unknownRow = page.getByRole("row", { name: /صيانة ملاعب كرة قدم/ });
    await expect(unknownRow.getByTestId("keyword-kd-source")).toContainText(
      "Unknown Source",
    );
    await expect(unknownRow.getByTestId("keyword-kd-source")).not.toContainText(
      "SE Ranking",
    );

    // 5. Numeric zero KD vs unavailable KD (Calculate action)
    const zeroRow = page.getByRole("row", { name: /عشب صناعي سهل/ });
    await expect(zeroRow.getByText("0", { exact: true }).first()).toBeVisible();
    await expect(zeroRow.getByTestId("keyword-kd-source")).toContainText(
      "Mangools",
    );

    const nullRow = page.getByRole("row", { name: /توريد نجيل صناعي/ });
    const calcBtn = nullRow.getByRole("button", { name: /Calculate/i });
    await expect(calcBtn).toBeVisible();

    // 6. No numeric Estimated KD score emitted anywhere
    await expect(page.getByText("OpenSEO — Estimated")).toHaveCount(0);

    // 7. Click row / Analyze SERP to inspect Mangools SERP table (RefDom 0 vs —, Intent, SERP feature count)
    await mangoolsRow.click();
    const mangoolsPanel = page.locator(
      '[data-testid="serp-mangools-competitors-panel"]:visible',
    );
    await expect(mangoolsPanel).toBeVisible({ timeout: 20_000 });
    await expect(mangoolsPanel.getByText("RefDom")).toBeVisible();
    await expect(mangoolsPanel.getByText("Intent: commercial")).toBeVisible();
    await expect(mangoolsPanel.getByText("2 SERP feature(s)")).toBeVisible();
    const firstCompRow = mangoolsPanel.locator("tbody tr").nth(0);
    const secondCompRow = mangoolsPanel.locator("tbody tr").nth(1);
    await expect(
      firstCompRow.getByText("0", { exact: true }).first(),
    ).toBeVisible();
    await expect(secondCompRow.getByText("—").first()).toBeVisible();

    // 8. Analyze Competition (Cache Only) in SERP panel — 0 credits, no fabricated numeric KD
    const cacheOnlyBtn = page.locator(
      '[data-testid="serp-analyze-cache-only-btn"]:visible',
    );
    await expect(cacheOnlyBtn).toBeVisible();
    await cacheOnlyBtn.click();
    const cacheCompResult = page.locator(
      '[data-testid="serp-cache-competition-result"]:visible',
    );
    await expect(cacheCompResult).toBeVisible({ timeout: 15_000 });
    await expect(
      cacheCompResult.getByText("serp_competition_only"),
    ).toBeVisible();
    await expect(
      cacheCompResult.getByText("No numeric KD fabricated"),
    ).toBeVisible();
    await expect(
      cacheCompResult.getByText(/Missing link metrics:.*RefDomains/i),
    ).toBeVisible();

    // 9. Calculate KD modal confirmation flow + Arabic RTL + Cache-Only button inside modal
    await calcBtn.click();
    await expect(page.getByText("Calculate Keyword Difficulty")).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.locator("bdi", { hasText: "توريد نجيل صناعي" }),
    ).toBeVisible();
    const confirmSubmit = page.getByRole("button", {
      name: "Calculate Difficulty",
      exact: true,
    });
    await expect(confirmSubmit).toBeDisabled();
    await page.getByRole("checkbox", { name: /I confirm spending/i }).check();
    await expect(confirmSubmit).toBeEnabled();

    await page.getByTestId("modal-analyze-competition-btn").click();
    await expect(page.getByTestId("modal-cache-only-competition")).toBeVisible({
      timeout: 15_000,
    });
    await page.getByRole("button", { name: "Cancel", exact: true }).click();

    expect(forbiddenRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("renders Arabic RTL KD provenance and Cache-Only Competition cleanly on mobile viewport (390x844)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const forbiddenRequests: string[] = [];
    page.on("request", (req) => {
      if (FORBIDDEN_EXTERNAL_RE.test(req.url())) {
        forbiddenRequests.push(req.url());
      }
    });

    await openKdFixturePage(page);

    const visibleSources = page.locator(
      '[data-testid="keyword-kd-source"]:visible',
    );
    await expect(visibleSources.first()).toBeVisible({ timeout: 30_000 });
    await expect(
      visibleSources.filter({ hasText: "DataForSEO — Historical" }).first(),
    ).toBeVisible();
    await expect(
      visibleSources.filter({ hasText: "Unknown Source" }).first(),
    ).toBeVisible();
    await expect(
      visibleSources.filter({ hasText: "SE Ranking" }).first(),
    ).toBeVisible();
    await expect(page.getByText("OpenSEO — Estimated")).toHaveCount(0);

    // Click the Arabic keyword row on mobile to set activeSerpKeyword, then open SERP Analysis tab
    await page
      .locator("tr:visible", { hasText: "عشب صناعي للملاعب" })
      .first()
      .click();
    await page.getByRole("button", { name: "SERP Analysis" }).click();
    const mobileSerpTab = page.getByTestId("serp-mobile-tab-panel");
    await expect(mobileSerpTab).toBeVisible({ timeout: 15_000 });
    const mobileCacheBtn = mobileSerpTab.getByTestId(
      "serp-analyze-cache-only-btn",
    );
    await expect(mobileCacheBtn).toBeVisible();
    await mobileCacheBtn.click();
    await expect(
      mobileSerpTab.getByTestId("serp-cache-competition-result"),
    ).toBeVisible({ timeout: 15_000 });

    expect(forbiddenRequests).toEqual([]);
  });
});
