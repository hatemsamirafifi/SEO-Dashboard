import { describe, expect, it } from "vitest";
import { resolveSharedUrlAuthorityEvidence } from "./shared-url-evidence";

const NOW = new Date("2026-11-30T12:00:00Z");

describe("Shared URL Authority Evidence Invariants", () => {
  it("matches exact ranking URLs across keywords and root trailing-slash equivalents while keeping paths, query strings, and schemes distinct", () => {
    const res = resolveSharedUrlAuthorityEvidence({
      organizationId: "org_a",
      now: NOW,
      observations: [
        {
          organizationId: "org_a",
          keyword: "عشب صناعي",
          rank: 1,
          url: "https://GrassEgypt.com",
          authorityScope: "url",
          pa: 24,
          da: 31,
          lps: 27,
          refDomains: 9,
          observedAt: "2026-11-28T00:00:00Z",
        },
        {
          organizationId: "org_a",
          keyword: "نجيل صناعي",
          rank: 2,
          url: "https://grassegypt.com/",
          authorityScope: "url",
          pa: 24,
          da: 31,
          lps: 27,
          refDomains: 9,
          observedAt: "2026-11-29T00:00:00Z",
        },
        {
          organizationId: "org_a",
          keyword: "عشب صناعي",
          rank: 3,
          url: "http://grassegypt.com/",
          authorityScope: "url",
          pa: 10,
          da: 31,
          observedAt: "2026-11-28T00:00:00Z",
        },
        {
          organizationId: "org_a",
          keyword: "عشب صناعي",
          rank: 4,
          url: "https://grassegypt.com/guide",
          authorityScope: "url",
          pa: 18,
          da: 31,
          observedAt: "2026-11-28T00:00:00Z",
        },
        {
          organizationId: "org_a",
          keyword: "عشب صناعي",
          rank: 5,
          url: "https://grassegypt.com/guide?page=1",
          authorityScope: "url",
          pa: 15,
          da: 31,
          observedAt: "2026-11-28T00:00:00Z",
        },
        {
          organizationId: "org_a",
          keyword: "عشب صناعي",
          rank: 6,
          url: "https://grassegypt.com/guide?page=2",
          authorityScope: "url",
          pa: 14,
          da: 31,
          observedAt: "2026-11-28T00:00:00Z",
        },
      ],
    });

    const httpsRoot = res.resolvedByUrl.get("https://grassegypt.com/");
    expect(httpsRoot?.observations).toHaveLength(2);
    expect(httpsRoot?.hasConflict).toBe(false);

    // Distinct scheme, distinct path, and distinct query strings never merge
    expect(res.resolvedByUrl.has("http://grassegypt.com/")).toBe(true);
    expect(res.resolvedByUrl.has("https://grassegypt.com/guide")).toBe(true);
    expect(res.resolvedByUrl.has("https://grassegypt.com/guide?page=1")).toBe(
      true,
    );
    expect(res.resolvedByUrl.has("https://grassegypt.com/guide?page=2")).toBe(
      true,
    );
    expect(res.resolvedByUrl.size).toBe(5);
  });

  it("enforces org isolation, rejects expired/domain-level/invalid URLs, deduplicates duplicate SERP positions, and flags conflicting metrics", () => {
    const res = resolveSharedUrlAuthorityEvidence({
      organizationId: "org_a",
      now: NOW,
      observations: [
        // Valid observation 1
        {
          organizationId: "org_a",
          keyword: "kw1",
          rank: 1,
          url: "https://example.com/page",
          authorityScope: "url",
          pa: 20,
          da: 30,
          refDomains: 5,
          observedAt: "2026-11-28T00:00:00Z",
        },
        // Duplicate SERP position for same keyword + canonical URL
        {
          organizationId: "org_a",
          keyword: "kw1",
          rank: 4,
          url: "https://example.com/page",
          authorityScope: "url",
          pa: 20,
          da: 30,
          refDomains: 5,
          observedAt: "2026-11-28T00:00:00Z",
        },
        // Conflicting observation from another keyword (never silently overwritten)
        {
          organizationId: "org_a",
          keyword: "kw2",
          rank: 2,
          url: "https://example.com/page",
          authorityScope: "url",
          pa: 28,
          da: 30,
          refDomains: 12,
          observedAt: "2026-11-29T00:00:00Z",
        },
        // Wrong organization (must be isolated)
        {
          organizationId: "org_b",
          keyword: "kw3",
          rank: 1,
          url: "https://other-org.com/",
          authorityScope: "url",
          pa: 40,
          da: 50,
          observedAt: "2026-11-29T00:00:00Z",
        },
        // Domain-level record (must never merge into URL-level evidence)
        {
          organizationId: "org_a",
          keyword: "kw1",
          rank: 1,
          url: "https://example.com/page",
          authorityScope: "domain",
          da: 30,
          observedAt: "2026-11-29T00:00:00Z",
        },
        // Expired observation
        {
          organizationId: "org_a",
          keyword: "kw4",
          rank: 1,
          url: "https://expired.example.com/",
          authorityScope: "url",
          pa: 15,
          observedAt: "2026-09-01T00:00:00Z",
          expiresAt: "2026-10-01T00:00:00Z",
        },
        // Missing URL
        {
          organizationId: "org_a",
          keyword: "kw1",
          rank: 9,
          url: "",
          authorityScope: "url",
          pa: 10,
          observedAt: "2026-11-29T00:00:00Z",
        },
      ],
    });

    expect(res.skippedWrongOrgCount).toBe(1);
    expect(res.skippedDomainLevelCount).toBe(1);
    expect(res.skippedExpiredCount).toBe(1);
    expect(res.skippedInvalidUrlCount).toBe(1);
    expect(res.duplicatePositionSkippedCount).toBe(1);

    expect(res.resolvedByUrl.has("https://other-org.com/")).toBe(false);
    expect(res.resolvedByUrl.has("https://expired.example.com/")).toBe(false);

    const entry = res.resolvedByUrl.get("https://example.com/page");
    expect(entry?.observations).toHaveLength(2);
    expect(entry?.hasConflict).toBe(true);
    expect(entry?.conflictFields).toEqual(["pa", "refDomains"]);
  });

  it("skips domain_or_uncertain_scope records like domain-level ones and supports requireSpecificPageUrl", () => {
    const res = resolveSharedUrlAuthorityEvidence({
      organizationId: "org_a",
      now: NOW,
      requireSpecificPageUrl: true,
      observations: [
        // Host-root URL with uncertain-scope metrics never merges into URL evidence.
        {
          organizationId: "org_a",
          keyword: "kw1",
          rank: 1,
          url: "https://uncertain.example.com/",
          authorityScope: "domain_or_uncertain_scope",
          da: 30,
          observedAt: "2026-11-29T00:00:00Z",
        },
        // Verified URL-level observation resolves.
        {
          organizationId: "org_a",
          keyword: "kw1",
          rank: 2,
          url: "https://example.com/page",
          authorityScope: "url",
          pa: 20,
          da: 30,
          refDomains: 5,
          observedAt: "2026-11-28T00:00:00Z",
        },
        // Verified-URL observation pointing at a host root: skipped under
        // requireSpecificPageUrl instead of counting as page authority.
        {
          organizationId: "org_a",
          keyword: "kw2",
          rank: 3,
          url: "https://root-target.example.com",
          authorityScope: "url",
          pa: 18,
          da: 26,
          observedAt: "2026-11-29T00:00:00Z",
        },
      ],
    });

    expect(res.skippedDomainLevelCount).toBe(1);
    expect(res.skippedRootUrlCount).toBe(1);
    expect(res.resolvedByUrl.size).toBe(1);
    expect(res.resolvedByUrl.has("https://example.com/page")).toBe(true);
    expect(res.resolvedByUrl.has("https://root-target.example.com/")).toBe(
      false,
    );
  });

  it("resolves verified host-root observations by default (requireSpecificPageUrl defaults to false)", () => {
    const res = resolveSharedUrlAuthorityEvidence({
      organizationId: "org_a",
      now: NOW,
      observations: [
        {
          organizationId: "org_a",
          keyword: "kw1",
          rank: 1,
          url: "https://root-target.example.com",
          authorityScope: "url",
          pa: 18,
          da: 26,
          observedAt: "2026-11-29T00:00:00Z",
        },
      ],
    });

    expect(res.skippedRootUrlCount).toBe(0);
    expect(res.resolvedByUrl.size).toBe(1);
    expect(res.resolvedByUrl.has("https://root-target.example.com/")).toBe(
      true,
    );
  });
});
