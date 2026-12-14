import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import type { PlatformProxy } from "wrangler";

// The store/ledger/r2-cache modules read `env` from "cloudflare:workers" at
// each call site, so a live getter lets this suite swap in the real Miniflare
// proxy env — including a fresh proxy after a forced dispose ("worker restart")
// that still persists to the SAME directory. No R2 mocks anywhere in this file.
const envHolder = vi.hoisted(() => ({ env: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({
  get env() {
    return envHolder.env;
  },
  waitUntil: vi.fn(),
}));

import { getCachedWithEtag, putCachedIfMatch } from "@/server/lib/r2-cache";
import {
  acquireSelectiveMangoolsBatchReservation,
  getPendingSelectiveMangoolsBatchUnits,
  settleMangoolsBatchHoldUnits,
} from "./selective-enrichment-ledger";
import {
  issueSelectiveConfirmationToken,
  resetSelectiveEnrichmentState,
  verifyAndConsumeSelectiveConfirmationToken,
  SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
  type SelectiveEnrichmentField,
  type SelectiveEnrichmentProvider,
} from "./selective-enrichment-store";

let proxy: PlatformProxy | null = null;
let persistDir = "";

beforeAll(async () => {
  persistDir = mkdtempSync(join(tmpdir(), "openseo-selective-r2-real-"));
  const { getPlatformProxy } = await import("wrangler");
  proxy = await getPlatformProxy({
    persist: { path: persistDir },
    remoteBindings: false,
  });
  envHolder.env = proxy.env as unknown;
}, 120_000);

afterAll(async () => {
  envHolder.env = undefined;
  await proxy?.dispose();
  proxy = null;
  if (persistDir) {
    rmSync(persistDir, { recursive: true, force: true });
  }
});

async function restartProxy(): Promise<void> {
  envHolder.env = undefined;
  await proxy?.dispose();
  proxy = null;
  const { getPlatformProxy } = await import("wrangler");
  // Same persist directory: durable R2 state must survive the restart.
  proxy = await getPlatformProxy({
    persist: { path: persistDir },
    remoteBindings: false,
  });
  envHolder.env = proxy.env as unknown;
}

const organizationId = "org_r2real";
const projectId = "proj_r2real";
const accountHash = "acct_r2real";
const fields: SelectiveEnrichmentField[] = ["keywordDifficulty"];
const provider: SelectiveEnrichmentProvider = "mangools_kd";

function tokenBindings(keywords: string[]) {
  return {
    organizationId,
    projectId,
    accountHash,
    provider,
    locationCode: 2818,
    languageCode: "ar",
    device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
    fields,
    keywords,
    maxAuthorizedCost: 1,
    chargeSource: "welcome" as const,
  };
}

async function issueWelcomeToken(
  keywords: string[] = ["إنشاء ملاعب صناعية"],
  options: { maxAuthorizedCost?: number; ttlMs?: number } = {},
): Promise<string> {
  return issueSelectiveConfirmationToken({
    ...tokenBindings(keywords),
    maxAuthorizedCost: options.maxAuthorizedCost ?? 1,
    budgetPool: "mangools:serps",
    estimatedCost: options.maxAuthorizedCost ?? 1,
    ttlMs: options.ttlMs,
  });
}

describe("Selective enrichment CAS on REAL Miniflare R2 (no mocks)", () => {
  it("creates objects atomically via ETag CAS and never overwrites on mismatch", async () => {
    const key = "selective:real-cas-create:test-1";
    expect(await putCachedIfMatch(key, { v: 1 }, 60, null)).toBe(true);
    // A second create-only write must lose the race (412-equivalent).
    expect(await putCachedIfMatch(key, { v: 2 }, 60, null)).toBe(false);
    const first = await getCachedWithEtag(key);
    expect(first.data).toEqual({ v: 1 });
    expect(first.etag).toBeTruthy();

    // ETag mismatch returns false and leaves the stored value untouched.
    expect(await putCachedIfMatch(key, { v: 3 }, 60, "bogus-etag")).toBe(false);
    const stillFirst = await getCachedWithEtag(key);
    expect(stillFirst.data).toEqual({ v: 1 });

    // The correct ETag wins and the value advances.
    expect(await putCachedIfMatch(key, { v: 4 }, 60, stillFirst.etag)).toBe(
      true,
    );
    expect((await getCachedWithEtag(key)).data).toEqual({ v: 4 });
  });

  it("lets exactly one of N concurrent token consumers win the single-use CAS race", async () => {
    resetSelectiveEnrichmentState();
    const token = await issueWelcomeToken();

    const attempts = Array.from({ length: 8 }, () =>
      verifyAndConsumeSelectiveConfirmationToken({
        token,
        organizationId,
        projectId,
        accountHash,
        provider,
        locationCode: 2818,
        languageCode: "ar",
        device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
        fields,
        keywords: ["إنشاء ملاعب صناعية"],
        liveCost: 1,
        expectedChargeSource: "welcome",
      }).then((r) => ({ ok: true as const, r })),
    );
    const settled = await Promise.allSettled(attempts);

    const fulfilled = settled.filter((s) => s.status === "fulfilled");
    const rejected = settled.filter(
      (s): s is PromiseRejectedResult => s.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(7);
    for (const r of rejected) {
      expect(String(r.reason)).toMatch(
        /consumed concurrently|already been used/,
      );
    }
    // The token is now permanently consumed in durable R2 state.
    await expect(
      verifyAndConsumeSelectiveConfirmationToken({
        token,
        organizationId,
        projectId,
        accountHash,
        provider,
        locationCode: 2818,
        languageCode: "ar",
        device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
        fields,
        keywords: ["إنشاء ملاعب صناعية"],
        liveCost: 1,
        expectedChargeSource: "welcome",
      }),
    ).rejects.toThrow("already been used");
  });

  it("keeps consumed tokens, batch holds, and expiry durable across a worker restart", async () => {
    resetSelectiveEnrichmentState();
    const consumedToken = await issueWelcomeToken();
    await verifyAndConsumeSelectiveConfirmationToken({
      token: consumedToken,
      organizationId,
      projectId,
      accountHash,
      provider,
      locationCode: 2818,
      languageCode: "ar",
      device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
      fields,
      keywords: ["إنشاء ملاعب صناعية"],
      liveCost: 1,
      expectedChargeSource: "welcome",
    });

    const hold = await acquireSelectiveMangoolsBatchReservation(
      organizationId,
      accountHash,
      5,
      10,
    );
    expect(
      await getPendingSelectiveMangoolsBatchUnits(organizationId, accountHash),
    ).toBe(5);
    // Wipe ALL process-local fallback state: what survives must be R2 state.
    resetSelectiveEnrichmentState();

    await restartProxy();

    // 1. Consumed-token replay is STILL rejected from durable R2 state.
    await expect(
      verifyAndConsumeSelectiveConfirmationToken({
        token: consumedToken,
        organizationId,
        projectId,
        accountHash,
        provider,
        locationCode: 2818,
        languageCode: "ar",
        device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
        fields,
        keywords: ["إنشاء ملاعب صناعية"],
        liveCost: 1,
        expectedChargeSource: "welcome",
      }),
    ).rejects.toThrow("already been used");

    // 2. The active batch hold survives the restart with its worst-case units.
    expect(
      await getPendingSelectiveMangoolsBatchUnits(organizationId, accountHash),
    ).toBe(5);
    await settleMangoolsBatchHoldUnits({
      organizationId,
      accountHash,
      holdId: hold.holdId,
      units: 2,
    });
    expect(
      await getPendingSelectiveMangoolsBatchUnits(organizationId, accountHash),
    ).toBe(3);
    await hold.release();
    expect(
      await getPendingSelectiveMangoolsBatchUnits(organizationId, accountHash),
    ).toBe(0);

    // 3. An expired token is rejected after expiry even across restarts.
    const expired = await issueWelcomeToken(["مقاول ملاعب"], { ttlMs: 80 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    await expect(
      verifyAndConsumeSelectiveConfirmationToken({
        token: expired,
        organizationId,
        projectId,
        accountHash,
        provider,
        locationCode: 2818,
        languageCode: "ar",
        device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
        fields,
        keywords: ["مقاول ملاعب"],
        liveCost: 1,
        expectedChargeSource: "welcome",
      }),
    ).rejects.toThrow("has expired");
  }, 90_000);
});
