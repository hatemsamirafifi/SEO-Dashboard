#!/usr/bin/env node
// Integration checks for the isolated SAM browser bridge.
//
// Required environment:
//   BRIDGE_URL, BRIDGE_TOKEN, SPA_URL
// Optional environment:
//   PRIVATE_TARGET_URL          direct private URL expected to be blocked (403)
//   REDIRECT_TO_PRIVATE_URL     public URL redirecting to a private target (403)
//   SUBRESOURCE_TO_PRIVATE_URL  public page embedding a private subresource
//   COOKIE_SET_URL / COOKIE_CHECK_URL
//                               pair to verify per-request cookie isolation.
//                               COOKIE_CHECK_URL must render "COOKIE_PRESENT" only
//                               if the cookie from COOKIE_SET_URL leaked.
//   SLOW_URL                    slow page used to verify abort cleanup
//
// Run with: BRIDGE_URL=... BRIDGE_TOKEN=... SPA_URL=... node bridge.integration.test.mjs

import assert from "node:assert/strict";

const bridgeUrl = (process.env.BRIDGE_URL ?? "").replace(/\/+$/, "");
const bridgeToken = process.env.BRIDGE_TOKEN ?? "";
const spaUrl = process.env.SPA_URL ?? "";

if (!bridgeUrl || !bridgeToken || !spaUrl) {
  console.error("BRIDGE_URL, BRIDGE_TOKEN, and SPA_URL are required.");
  process.exit(1);
}

const authHeaders = {
  authorization: `Bearer ${bridgeToken}`,
  "content-type": "application/json",
};

/** @param {number} ms */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function asRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value));
}

/**
 * @param {string} url
 * @param {Record<string, unknown>} [extra]
 * @param {{ signal?: AbortSignal }} [init]
 */
async function browse(url, extra = {}, init = {}) {
  const response = await fetch(`${bridgeUrl}/v1/browse`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ url, timeoutMs: 15_000, ...extra }),
    signal: init.signal,
  });
  /** @type {unknown} */
  const raw = await response.json();
  return { status: response.status, body: asRecord(raw) };
}

async function health() {
  const response = await fetch(`${bridgeUrl}/health`);
  /** @type {unknown} */
  const raw = await response.json();
  return { status: response.status, body: asRecord(raw) };
}

/**
 * @param {string} url
 * @param {string} label
 */
async function expectBlocked(url, label) {
  const { status, body } = await browse(url);
  assert.equal(status, 403, `${label}: expected 403, got ${status}`);
  assert.equal(body.ok, false, `${label}: ok should be false`);
  assert.equal(body.reason, "blocked_ssrf", `${label}: expected blocked_ssrf`);
  console.log(`ok - blocked ${label}`);
}

async function run() {
  let healthResult = await health();
  assert.equal(healthResult.status, 200, "health must return HTTP 200");
  assert.equal(healthResult.body.ok, true, "health ok must be true");
  assert.equal(healthResult.body.status, "healthy", "health status");
  assert.equal(
    typeof healthResult.body.ready,
    "boolean",
    "health ready must be boolean",
  );
  assert.equal(
    typeof healthResult.body.warming,
    "boolean",
    "health warming must be boolean",
  );
  assert.equal(
    typeof healthResult.body.activeContexts,
    "number",
    "health activeContexts",
  );
  assert.equal(
    typeof healthResult.body.maxConcurrency,
    "number",
    "health maxConcurrency",
  );
  assert.equal(
    typeof healthResult.body.browserRunning,
    "boolean",
    "health browserRunning",
  );
  assert.ok(
    healthResult.body.lastLaunchDurationMs === null ||
      typeof healthResult.body.lastLaunchDurationMs === "number",
    "health lastLaunchDurationMs must be number or null",
  );
  // Wait briefly for prewarmed Chromium to report ready before browsing.
  for (let i = 0; i < 60 && healthResult.body.ready !== true; i += 1) {
    if (healthResult.body.warming !== true) break;
    await sleep(500);
    healthResult = await health();
  }
  console.log(
    `ok - health endpoint (ready=${String(healthResult.body.ready)}, launchMs=${String(healthResult.body.lastLaunchDurationMs)})`,
  );

  const unauthResponse = await fetch(`${bridgeUrl}/v1/browse`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: spaUrl }),
  });
  assert.equal(unauthResponse.status, 401, "missing token must return 401");
  console.log("ok - unauthenticated browse rejected with 401");

  const rendered = await browse(spaUrl, { captureScreenshot: true });
  assert.equal(rendered.status, 200, "SPA browse must return 200");
  assert.equal(rendered.body.ok, true, "SPA browse ok");
  assert.equal(rendered.body.renderedWithJs, true, "SPA renderedWithJs");
  assert.equal(
    rendered.body.provenance,
    "public_rendered_web_observation",
    "SPA provenance",
  );
  assert.equal(
    rendered.body.contentTrust,
    "untrusted_research_data",
    "SPA contentTrust",
  );
  assert.ok(
    typeof rendered.body.visibleText === "string" &&
      rendered.body.visibleText.length > 0,
    "SPA visibleText must be populated",
  );
  const headings = asRecord(rendered.body.headings);
  assert.ok(Array.isArray(headings.h1), "SPA headings.h1 must be an array");
  assert.ok(
    typeof rendered.body.screenshotBase64 === "string" &&
      rendered.body.screenshotBase64.length > 0,
    "screenshot must be captured as base64",
  );
  console.log("ok - SPA extraction with JS-rendered content and screenshot");

  if (process.env.PRIVATE_TARGET_URL) {
    await expectBlocked(process.env.PRIVATE_TARGET_URL, "PRIVATE_TARGET_URL");
  }
  await expectBlocked("http://127.0.0.1:1/", "loopback literal");
  await expectBlocked(
    "http://169.254.169.254/latest/meta-data/",
    "cloud metadata literal",
  );
  await expectBlocked("http://open-seo-dev:3001/", "Docker service hostname");
  await expectBlocked("file:///etc/passwd", "file scheme");

  if (process.env.REDIRECT_TO_PRIVATE_URL) {
    await expectBlocked(
      process.env.REDIRECT_TO_PRIVATE_URL,
      "REDIRECT_TO_PRIVATE_URL",
    );
  }

  if (process.env.SUBRESOURCE_TO_PRIVATE_URL) {
    const subresource = await browse(process.env.SUBRESOURCE_TO_PRIVATE_URL);
    assert.equal(
      subresource.status,
      200,
      "page with blocked subresource should still render",
    );
    assert.equal(subresource.body.ok, true, "subresource page ok");
    const blockedCount = Number(subresource.body.blockedSubrequestsCount ?? 0);
    assert.ok(blockedCount >= 1, "blockedSubrequestsCount must be >= 1");
    console.log("ok - blocked subresource counted");
  }

  if (process.env.COOKIE_SET_URL && process.env.COOKIE_CHECK_URL) {
    const setResult = await browse(process.env.COOKIE_SET_URL);
    assert.equal(setResult.status, 200, "cookie set page must load");
    const checkResult = await browse(process.env.COOKIE_CHECK_URL);
    assert.equal(checkResult.status, 200, "cookie check page must load");
    assert.equal(checkResult.body.ok, true, "cookie check page ok");
    assert.ok(
      typeof checkResult.body.visibleText === "string" &&
        !/COOKIE_PRESENT/i.test(checkResult.body.visibleText),
      "cookie must not leak across isolated browser contexts",
    );
    console.log("ok - cookie isolation across requests");
  }

  if (process.env.SLOW_URL) {
    const controller = new AbortController();
    const pending = fetch(`${bridgeUrl}/v1/browse`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        url: process.env.SLOW_URL,
        timeoutMs: 30_000,
      }),
      signal: controller.signal,
    }).catch(() => null);
    let sawActive = false;
    for (let i = 0; i < 50; i += 1) {
      await sleep(200);
      const check = await health();
      if (Number(check.body.activeContexts ?? 0) >= 1) {
        sawActive = true;
        break;
      }
    }
    assert.equal(sawActive, true, "slow request should become active");
    controller.abort();
    await pending;
    let settled = false;
    for (let i = 0; i < 100; i += 1) {
      await sleep(200);
      const check = await health();
      if (Number(check.body.activeContexts ?? 0) === 0) {
        settled = true;
        break;
      }
    }
    assert.equal(
      settled,
      true,
      "activeContexts must return to 0 after client cancellation",
    );
    console.log("ok - client cancellation cleans up context");
  }

  console.log("All browser bridge integration checks passed.");
}

try {
  await run();
  process.exit(0);
} catch (error) {
  console.error("Browser bridge integration check failed:");
  console.error(error);
  process.exit(1);
}
