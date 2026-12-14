import { describe, expect, it } from "vitest";
import {
  resolveRankTrackingTarget,
  sanitizeTrackingKeywords,
} from "./SerperRankTracking";
import type { SerperRankTrackingConfigSummary } from "./SerperRankTracking";

function summary(
  params: Partial<SerperRankTrackingConfigSummary>,
): SerperRankTrackingConfigSummary {
  return {
    configId: "cfg_1",
    domain: "example.com",
    devices: "both",
    locationCode: 2818,
    languageCode: "ar",
    ...params,
  };
}

describe("resolveRankTrackingTarget (scope-aware)", () => {
  it("is unambiguous with exactly one active matching-market config", () => {
    const target = resolveRankTrackingTarget(
      [
        summary({ configId: "cfg_far", locationCode: 2682 }),
        summary({ configId: "cfg_market" }),
      ],
      2818,
      "ar",
    );
    expect(target).toEqual({
      kind: "unambiguous",
      configId: "cfg_market",
      domain: "example.com",
      devices: "Desktop + Mobile",
    });
  });

  it("returns multiple for several matching configs (desktop/mobile distinction preserved)", () => {
    const target = resolveRankTrackingTarget(
      [
        summary({ configId: "cfg_a", devices: "desktop" }),
        summary({
          configId: "cfg_b",
          devices: "mobile",
          domain: "alt.example.com",
        }),
      ],
      2818,
      "ar",
    );
    expect(target.kind).toBe("multiple");
    if (target.kind === "multiple") {
      expect(target.configs.map((c) => c.configId)).toEqual(["cfg_a", "cfg_b"]);
    }
  });

  it("returns none for language mismatch / other markets only", () => {
    expect(
      resolveRankTrackingTarget([summary({ languageCode: "en" })], 2818, "ar")
        .kind,
    ).toBe("none");
    expect(resolveRankTrackingTarget([summary({})], 2682, "ar").kind).toBe(
      "none",
    );
    expect(resolveRankTrackingTarget([], 2818, "ar").kind).toBe("none");
  });
});

describe("sanitizeTrackingKeywords", () => {
  it("skips over-length keywords and dedupes", () => {
    const long = "x".repeat(201);
    const result = sanitizeTrackingKeywords([
      "seo",
      long,
      "seo",
      " x  x  x  x ",
    ]);
    expect(result.usable).toEqual(["seo", " x  x  x  x "]);
    expect(result.skipped).toBe(1);
  });

  it("keeps keywords exactly at the 200-char limit", () => {
    const atLimit = "y".repeat(200);
    expect(sanitizeTrackingKeywords([atLimit])).toEqual({
      usable: [atLimit],
      skipped: 0,
    });
  });
});
