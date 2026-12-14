import { defineConfig } from "@playwright/test";

const existingBaseUrl = process.env.PLAYWRIGHT_BASE_URL?.trim();
const fixturePort = 3197;
const fixtureUrl = `http://127.0.0.1:${fixturePort}`;

export default defineConfig({
  testDir: "./e2e",
  testIgnore:
    process.env.PLAYWRIGHT_SERANKING_MOCK === "1"
      ? []
      : ["**/seranking-selective-sync.spec.ts"],
  timeout: 75_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: existingBaseUrl || fixtureUrl,
    actionTimeout: 15_000,
    navigationTimeout: 45_000,
    channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  // An explicit base URL runs against an already-started application.
  webServer: existingBaseUrl
    ? undefined
    : {
        // The runner creates a disposable D1/R2 persistence root, applies the
        // local migrations there, and starts `vite dev --mode e2e` with
        // provider credentials scrubbed. It never touches `.wrangler/state/v3`.
        command: "node scripts/e2e-isolated-server.mjs",
        url: fixtureUrl,
        env: {
          NODE_OPTIONS: "",
          PORT: String(fixturePort),
        },
        reuseExistingServer: false,
        timeout: 300_000,
      },
});
