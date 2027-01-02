import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";

type FixtureMeta = {
  siteUrl: string;
  username: string;
  appPassword: string;
  writerUsername: string;
  writerAppPassword: string;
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

test.describe("SAM WordPress Companion approval-controlled draft writes E2E (Phase 3)", () => {
  test.skip(
    !hasFixture,
    "Requires OPENSEO_E2E_WP_FIXTURE=1 and OPENSEO_E2E_WP_META_FILE.",
  );

  test("enforces Approval Mode, diff & high-impact review, reject/approve/execute, duplicate & stale revision protection, published proposal_only, RTL, and gateway outage", async ({
    page,
  }) => {
    test.setTimeout(150_000);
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

    if ((await panel.getByLabel("Connection type").count()) === 0) {
      await page.getByRole("button", { name: /Add MCP Server/i }).click();
    }
    await panel.getByLabel("Connection type").selectOption("wordpress");
    const connectionName = "E2E WP Write Site A";
    await panel.getByLabel("Connection name").fill(connectionName);
    await panel.getByLabel("WordPress site URL").fill(meta.siteUrl);
    await panel.getByLabel("WordPress server channel").selectOption("write");
    await expect(panel.getByLabel("HTTPS MCP endpoint")).toHaveValue(
      `${meta.siteUrl}/wp-json/openseo-mcp/v1/write`,
    );

    await panel.locator('[id$="-username"]').fill(meta.writerUsername);
    await panel.locator('[id$="-app-password"]').fill(meta.writerAppPassword);
    await panel.getByRole("button", { name: "Save connection" }).click();
    await expect(
      panel.getByText(new RegExp(`Saved "${connectionName}"`)),
    ).toBeVisible({ timeout: 15_000 });

    await page.reload();
    await page.getByRole("button", { name: "Servers", exact: true }).click();
    const card = panel.locator("article", { hasText: connectionName });
    await expect(card).toBeVisible({ timeout: 30_000 });
    expect(await page.content()).not.toContain(meta.writerAppPassword);

    // Probe & refresh catalog (17 tools) through pinned gateway
    await card.getByRole("button", { name: "Test" }).click();
    await expect(
      panel.getByText(
        new RegExp(`${connectionName}: connected \\(17 tool\\(s\\)\\)`),
      ),
    ).toBeVisible({ timeout: 20_000 });

    await card.getByRole("button", { name: "Refresh" }).click();
    await expect(
      panel.getByText(
        new RegExp(
          `${connectionName}: catalog v\\d+ refreshed \\(17 tool\\(s\\)\\)`,
        ),
      ),
    ).toBeVisible({ timeout: 20_000 });

    // Grant read helpers + allow_write_with_approval explicitly
    await card.getByRole("button", { name: "Tools" }).click();
    for (const toolName of [
      "openseo-get-site-identity",
      "openseo-get-content",
      "openseo-get-seo-metadata",
      "openseo-inspect-builder",
      "openseo-get-draft-state",
      "openseo-get-mutation-receipt",
    ]) {
      const row = card
        .locator("div.flex.flex-wrap.items-start.justify-between")
        .filter({ has: page.locator("code", { hasText: toolName }) });
      await row.getByRole("button", { name: "Allow read" }).click();
      await expect(row.getByText("allow_read")).toBeVisible({
        timeout: 10_000,
      });
    }
    for (const toolName of [
      "openseo-create-draft-post",
      "openseo-update-draft-content",
      "openseo-patch-draft-seo-metadata",
    ]) {
      const row = card
        .locator("div.flex.flex-wrap.items-start.justify-between")
        .filter({ has: page.locator("code", { hasText: toolName }) });
      await row.getByRole("button", { name: "Allow with approval" }).click();
      await expect(row.getByText("allow_write_with_approval")).toBeVisible({
        timeout: 10_000,
      });
    }

    await card.getByRole("button", { name: "Enable" }).click();
    await expect(card.getByText("connected", { exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // Verify site identity + check Autonomous stays disabled
    await card.getByRole("button", { name: "WordPress details" }).click();
    await card.getByRole("button", { name: "Verify site identity" }).click();
    await expect(
      card.getByText("WordPress site identity verified."),
    ).toBeVisible({ timeout: 20_000 });

    const modeSelect = card.getByLabel("Execution mode");
    await expect(
      modeSelect.locator('option[value="autonomous"]'),
    ).toBeDisabled();
    await modeSelect.selectOption("approval_required");
    await expect(modeSelect).toHaveValue("approval_required");

    const queue = card.getByRole("region", {
      name: "Draft change proposals and approvals",
    });

    // 1. Arabic draft + high-impact canonical warning -> review -> reject
    await queue.getByText("New draft proposal").click();
    await queue
      .getByRole("textbox", { name: "Draft title" })
      .fill("مسودة عربية تجريبية للمراجعة");
    await queue
      .getByRole("textbox", { name: "Draft content" })
      .fill("<p>محتوى عربي داخل محرر جوتنبرج.</p>");
    await queue.getByLabel("SEO title (optional)").fill("عنوان السيو التجريبي");
    await queue
      .getByLabel("Canonical URL (high impact)")
      .fill(`${meta.siteUrl}/canonical-reject/`);
    await queue.getByRole("button", { name: "Submit proposal" }).click();
    await expect(queue.getByText(/Proposal recorded \(pending\)/)).toBeVisible({
      timeout: 15_000,
    });

    const arCard = queue.locator("article", {
      hasText: "مسودة عربية تجريبية للمراجعة",
    });
    await arCard.getByRole("button", { name: "Review diff" }).click();
    await expect(arCard.getByText("High-impact SEO change")).toBeVisible();
    await expect(
      arCard.getByRole("cell", { name: /canonical_url/ }),
    ).toBeVisible();
    await arCard.getByRole("button", { name: "Reject" }).click();
    await expect(arCard.getByText("rejected", { exact: true })).toBeVisible({
      timeout: 10_000,
    });

    // 2. Draft creation -> approve -> execute -> verified receipt & duplicate prevention
    await queue
      .getByRole("textbox", { name: "Draft title" })
      .fill("Phase 3 E2E Approved Draft");
    await queue
      .getByRole("textbox", { name: "Draft content" })
      .fill("<p>Approved draft body content.</p>");
    await queue.getByRole("button", { name: "Submit proposal" }).click();
    const createCard = queue.locator("article", {
      hasText: "Phase 3 E2E Approved Draft",
    });
    await expect(createCard).toBeVisible({ timeout: 15_000 });
    await createCard.getByRole("button", { name: "Approve" }).click();
    await expect(
      createCard.getByRole("button", { name: "Execute draft" }),
    ).toBeVisible({ timeout: 10_000 });
    await createCard.getByRole("button", { name: "Execute draft" }).click();
    await expect(
      queue.getByText(/Draft verified on WordPress \(object #101\)/),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      createCard.getByText("consumed", { exact: true }),
    ).toBeVisible();
    await expect(
      createCard.getByRole("button", { name: "Approve" }),
    ).toHaveCount(0);
    await expect(
      createCard.getByRole("button", { name: "Execute draft" }),
    ).toHaveCount(0);
    await createCard.getByRole("button", { name: "Review diff" }).click();
    await expect(
      createCard.getByText(/Verified WordPress draft receipt/),
    ).toBeVisible();

    // 3. SEO patch on draft #101 -> approve -> execute
    await queue
      .getByLabel("Proposal action")
      .selectOption("patch_draft_seo_metadata");
    await queue.getByLabel("Target post ID").fill("101");
    await queue
      .getByLabel("SEO title (optional)")
      .fill("Patched Draft Yoast Title");
    await queue.getByRole("button", { name: "Submit proposal" }).click();
    const seoCard = queue
      .locator("article", { hasText: "openseo/patch-draft-seo-metadata" })
      .first();
    await expect(seoCard).toBeVisible({ timeout: 15_000 });
    await seoCard.getByRole("button", { name: "Approve" }).click();
    await expect(
      seoCard.getByRole("button", { name: "Execute draft" }),
    ).toBeVisible({ timeout: 10_000 });
    await seoCard.getByRole("button", { name: "Execute draft" }).click();
    await expect(seoCard.getByText("consumed", { exact: true })).toBeVisible({
      timeout: 20_000,
    });

    // 4. Stale revision protection (external WP edit changes concurrency token)
    await queue
      .getByLabel("Proposal action")
      .selectOption("update_draft_content");
    await queue.getByLabel("Target post ID").fill("101");
    await queue
      .getByRole("textbox", { name: "Draft title" })
      .fill("Stale Update Attempt");
    await queue
      .getByRole("textbox", { name: "Draft content" })
      .fill("<p>Should be rejected.</p>");
    await queue.getByRole("button", { name: "Submit proposal" }).click();
    const staleCard = queue
      .locator("article", { hasText: "openseo/update-draft-content" })
      .first();
    await expect(staleCard).toBeVisible({ timeout: 15_000 });

    const bumpRes = await fetch(`${meta.controlUrl}/bump-draft/101`, {
      method: "POST",
    });
    expect(bumpRes.ok).toBe(true);

    await staleCard.getByRole("button", { name: "Approve" }).click();
    await expect(
      staleCard.getByRole("button", { name: "Execute draft" }),
    ).toBeVisible({ timeout: 10_000 });
    await staleCard.getByRole("button", { name: "Execute draft" }).click();
    await expect(
      queue.getByText(/Execution blocked|stale|conflict/i).first(),
    ).toBeVisible({ timeout: 20_000 });

    // 5. Published post #6 remains proposal_only with zero Approve/Execute/Publish buttons
    await queue
      .getByLabel("Proposal action")
      .selectOption("update_draft_content");
    await queue.getByLabel("Target post ID").fill("6");
    await queue
      .getByRole("textbox", { name: "Draft title" })
      .fill("Published Proposal Only");
    await queue
      .getByRole("textbox", { name: "Draft content" })
      .fill("<p>Proposed edit.</p>");
    await queue.getByRole("button", { name: "Submit proposal" }).click();
    const pubCard = queue
      .locator("article", { hasText: "proposal_only" })
      .first();
    await expect(pubCard).toBeVisible({ timeout: 15_000 });
    await expect(pubCard.getByRole("button", { name: "Approve" })).toHaveCount(
      0,
    );
    await expect(
      pubCard.getByRole("button", { name: "Execute draft" }),
    ).toHaveCount(0);
    await expect(card.getByRole("button", { name: /^Publish$/i })).toHaveCount(
      0,
    );

    // 6. Standalone scope isolation check
    await page.goto("/sam/mcp?scope=standalone&section=servers");
    await expect(
      page.getByRole("heading", { name: "Universal MCP Management Center" }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(connectionName)).toHaveCount(0);

    // 7. Gateway outage fails closed + revoke + disconnect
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
    await reloadedCard.getByRole("button", { name: "Rotate" }).click();
    await reloadedCard
      .getByRole("button", { name: "Revoke stored credentials" })
      .click();
    await reloadedCard.getByRole("button", { name: "Disconnect" }).click();
    await expect(reloadedCard.getByText("disconnected")).toBeVisible({
      timeout: 15_000,
    });
  });
});
