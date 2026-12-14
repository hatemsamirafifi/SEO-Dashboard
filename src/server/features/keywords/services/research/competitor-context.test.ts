import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCompetitorKeywordsCacheKey,
  buildKeywordGapCacheKey,
} from "@/server/lib/mangools/credits";
import {
  dedupeNormalizedCompetitorDomains,
  extractCompetitorDomainsFromSnapshotItems,
  extractCompetitorDomainsFromText,
  normalizeCompetitorDomain,
  resolveProjectCompetitorDomains,
} from "./competitor-context";

/* ------------------------------------------------------------------ */
/*  Fake D1 (@/db + @/db/schema)                                       */
/* ------------------------------------------------------------------ */

const dbHarness = vi.hoisted(() => {
  type FakeRow = Record<string, unknown> & { projectId: string };
  const stores: Record<string, FakeRow[]> = {
    competitor_snapshots: [],
    sam_project_memory: [],
    project_client_profiles: [],
  };

  type FakeTable = { __name: string } & Record<string, string>;
  const schema = {
    competitorSnapshots: {
      __name: "competitor_snapshots",
      id: "competitor_snapshots.id",
      projectId: "competitor_snapshots.project_id",
      itemsJson: "competitor_snapshots.items_json",
      fetchedAt: "competitor_snapshots.fetched_at",
    },
    samProjectMemory: {
      __name: "sam_project_memory",
      projectId: "sam_project_memory.project_id",
      label: "sam_project_memory.label",
      content: "sam_project_memory.content",
      updatedAt: "sam_project_memory.updated_at",
    },
    projectClientProfiles: {
      __name: "project_client_profiles",
      projectId: "project_client_profiles.project_id",
      notes: "project_client_profiles.notes",
    },
  } satisfies Record<string, FakeTable>;

  const fakeDb = {
    select: (_fields: Record<string, unknown>) => {
      const state: { table: FakeTable | null; whereSql: string } = {
        table: null,
        whereSql: "",
      };
      const finalize = (limit: number): Promise<FakeRow[]> => {
        const table = state.table;
        if (!table) return Promise.resolve([]);
        const rows = stores[table.__name] ?? [];
        // Strict project isolation: a row may only be returned when its
        // projectId is part of the WHERE clause bound values. If the code
        // under test drops the `where(eq(...projectId, projectId))` scope,
        // rows of other projects leak into the result and the tests fail.
        const scoped = rows.filter((row) =>
          state.whereSql.includes(row.projectId),
        );
        return Promise.resolve(scoped.slice(0, limit));
      };
      const chain = {
        from: (table: FakeTable) => {
          state.table = table;
          return chain;
        },
        where: (clause: unknown) => {
          try {
            state.whereSql = JSON.stringify(clause) ?? "";
          } catch {
            state.whereSql = "";
          }
          return chain;
        },
        orderBy: (_clause: unknown) => chain,
        limit: (n: number) => finalize(n),
      };
      return chain;
    },
  };

  return { stores, schema, fakeDb };
});

vi.mock("@/db", () => ({ db: dbHarness.fakeDb }));
vi.mock("@/db/schema", () => dbHarness.schema);

/* ------------------------------------------------------------------ */
/*  Fake R2 bucket (prefix list only)                                  */
/* ------------------------------------------------------------------ */

const r2Harness = vi.hoisted(() => ({
  keys: new Set<string>(),
  listedPrefixes: [] as string[],
}));

vi.mock("cloudflare:workers", () => ({
  env: {
    R2: {
      list: async (input: { prefix: string }) => {
        r2Harness.listedPrefixes.push(input.prefix);
        const objects = [...r2Harness.keys]
          .filter((key) => key.startsWith(input.prefix))
          .map((key) => ({ key }));
        return { objects, truncated: false };
      },
    },
  },
  waitUntil: vi.fn(),
}));

/* ------------------------------------------------------------------ */
/*  Fixtures                                                           */
/* ------------------------------------------------------------------ */

const TARGET_DOMAIN = "egy-green.com";
const TURF_ORG = "org_sports";
const TURF_PROJECT = "proj_sports";
const OTHER_ORG = "org_saas";
const OTHER_PROJECT = "proj_saas_crm";

const TURF_SCOPE = {
  organizationId: TURF_ORG,
  projectId: TURF_PROJECT,
  accountFingerprint: "accthash111",
};
const OTHER_SCOPE = {
  organizationId: OTHER_ORG,
  projectId: OTHER_PROJECT,
  accountFingerprint: "accthash222",
};

function seedCompetitorSnapshotRow(input: {
  projectId: string;
  items: unknown[];
  itemsJson?: string;
}): void {
  dbHarness.stores.competitor_snapshots.push({
    projectId: input.projectId,
    itemsJson: input.itemsJson ?? JSON.stringify(input.items),
    fetchedAt: "2026-11-20T00:00:00.000Z",
  });
}

function seedMangoolsCacheKeys(input: {
  scope: {
    organizationId: string;
    projectId: string;
    accountFingerprint: string;
  };
  competitorDomains: string[];
  targetDomain?: string;
}): void {
  for (const domain of input.competitorDomains) {
    r2Harness.keys.add(
      `dataforseo-cache/${buildCompetitorKeywordsCacheKey({
        domain,
        locationCode: 2818,
        languageCode: "ar",
        page: 0,
        ...input.scope,
      })}`,
    );
  }
  if (input.targetDomain && input.competitorDomains.length > 0) {
    r2Harness.keys.add(
      `dataforseo-cache/${buildKeywordGapCacheKey({
        targetDomain: input.targetDomain,
        competitorDomains: input.competitorDomains,
        locationCode: 2818,
        languageCode: "ar",
        ...input.scope,
      })}`,
    );
  }
}

function resetStores(): void {
  for (const key of Object.keys(dbHarness.stores)) {
    dbHarness.stores[key] = [];
  }
  r2Harness.keys.clear();
  r2Harness.listedPrefixes.length = 0;
}

beforeEach(resetStores);

/* ------------------------------------------------------------------ */
/*  Unit: normalizeCompetitorDomain                                    */
/* ------------------------------------------------------------------ */

describe("normalizeCompetitorDomain / dedupeNormalizedCompetitorDomains", () => {
  it("normalizes scheme, path, port, trailing dot, and www alias", () => {
    expect(
      normalizeCompetitorDomain("  https://WWW.Turf-Egypt.com:8443/x?q=1  "),
    ).toBe("turf-egypt.com");
    expect(normalizeCompetitorDomain("turf-ms.com.")).toBe("turf-ms.com");
    expect(normalizeCompetitorDomain("WWW.TURF-EGYPT.COM")).toBe(
      "turf-egypt.com",
    );
  });

  it("rejects invalid hosts: single labels, IPs, file names, unicode hosts", () => {
    expect(normalizeCompetitorDomain("competitors")).toBeNull();
    expect(normalizeCompetitorDomain("vs")).toBeNull();
    expect(normalizeCompetitorDomain("منافسين")).toBeNull();
    expect(normalizeCompetitorDomain("192.168.1.1")).toBeNull();
    // Paths/queries are stripped; the bare host remains valid.
    expect(normalizeCompetitorDomain("egy-green.com/data/turfs.json")).toBe(
      "egy-green.com",
    );
    expect(normalizeCompetitorDomain("items.json")).toBeNull();
    expect(normalizeCompetitorDomain("ملاعب-صناعية.com")).toBeNull();
    expect(normalizeCompetitorDomain("")).toBeNull();
    expect(normalizeCompetitorDomain("http://localhost:3000")).toBeNull();
  });

  it("dedupes, filters the target domain itself, and drops noise domains", () => {
    const deduped = dedupeNormalizedCompetitorDomains(
      [
        "www.turf-egypt.com",
        "https://turf-egypt.com/a",
        "facebook.com",
        "egy-green.com",
        "www.egy-green.com",
        "turf-ms.com",
      ],
      "https://egy-green.com/",
    );
    expect(deduped).toEqual(["turf-egypt.com", "turf-ms.com"]);
  });
});

/* ------------------------------------------------------------------ */
/*  Unit: snapshot + free-text extraction                              */
/* ------------------------------------------------------------------ */

describe("extractCompetitorDomainsFromSnapshotItems", () => {
  it("reads main_domain / domain / url fields, skipping noise and target", () => {
    const domains = extractCompetitorDomainsFromSnapshotItems(
      [
        { main_domain: "turf-egypt.com", metrics: { organic: 10 } },
        { domain: "www.turf-ms.com" },
        { domain: "google.com" },
        { url: "https://turf-eg.net/courts" },
        { url: "not-a-url" },
        {},
      ],
      "egy-green.com",
    );
    expect(domains).toEqual(["turf-egypt.com", "turf-ms.com", "turf-eg.net"]);
  });

  it("unwraps a DataForSEO-shaped payload with an `items` array", () => {
    const domains = extractCompetitorDomainsFromSnapshotItems(
      { total_count: 2, items: [{ main_domain: "turf-egypt.com" }] },
      null,
    );
    expect(domains).toEqual(["turf-egypt.com"]);
  });

  it("rejects non-array and corrupt payloads via Zod", () => {
    expect(extractCompetitorDomainsFromSnapshotItems("oops", null)).toEqual([]);
    expect(extractCompetitorDomainsFromSnapshotItems(42, null)).toEqual([]);
  });
});

describe("extractCompetitorDomainsFromText", () => {
  it("extracts competitor domains only from explicit competitor cues", () => {
    const domains = extractCompetitorDomainsFromText(
      "أهم منافسين للعميل هم turf-egypt.com و turf-ms.com في سوق الملاعب الصناعية",
      null,
    );
    expect(domains).toEqual(["turf-egypt.com", "turf-ms.com"]);
  });

  it("extracts domains from English competitor/vs clauses", () => {
    const domains = extractCompetitorDomainsFromText(
      "Main competitors: turf-egypt.com; we benchmark vs turf-ms.com",
      null,
    );
    expect(domains).toEqual(["turf-egypt.com", "turf-ms.com"]);
  });

  it("ignores domains mentioned without any competitor cue", () => {
    const domains = extractCompetitorDomainsFromText(
      "Useful reference: turf-egypt.com and google.com for keyword ideas",
      null,
    );
    expect(domains).toEqual([]);
  });

  it("never invents competitors from hardcoded sector words", () => {
    const domains = extractCompetitorDomainsFromText(
      "منافسة الملاعب الصناعية قوية في مصر، ونحتاج استراتيجية محتوى",
      null,
    );
    expect(domains).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  resolveProjectCompetitorDomains                                    */
/* ------------------------------------------------------------------ */

describe("resolveProjectCompetitorDomains", () => {
  it("gives explicit user-supplied domains precedence, normalized and target-filtered", async () => {
    seedMangoolsCacheKeys({
      scope: TURF_SCOPE,
      competitorDomains: ["cache-only-comp.com"],
      targetDomain: TARGET_DOMAIN,
    });
    const res = await resolveProjectCompetitorDomains({
      organizationId: TURF_ORG,
      projectId: TURF_PROJECT,
      targetDomain: `https://www.${TARGET_DOMAIN}/`,
      explicitCompetitorDomains: [
        "  https://WWW.Turf-Egypt.com:8443/path ",
        "turf-ms.com.",
        "items.json",
        `www.${TARGET_DOMAIN}`,
      ],
    });
    expect(res).toEqual({
      status: "resolved",
      source: "explicit",
      domains: ["turf-egypt.com", "turf-ms.com"],
    });
  });

  it("reports unavailable with reason when only invalid/target domains were supplied", async () => {
    const res = await resolveProjectCompetitorDomains({
      organizationId: TURF_ORG,
      projectId: TURF_PROJECT,
      targetDomain: TARGET_DOMAIN,
      explicitCompetitorDomains: ["egy-green.com", "not a domain", "ملاعب"],
    });
    expect(res.status).toBe("unavailable");
    expect(res.source).toBe("explicit");
    expect(res.domains).toEqual([]);
    expect(res.reason).toBeTruthy();
  });

  it("treats an empty array as no explicit input and resolves from project sources", async () => {
    seedMangoolsCacheKeys({
      scope: TURF_SCOPE,
      competitorDomains: ["turf-egypt.com"],
      targetDomain: TARGET_DOMAIN,
    });
    const res = await resolveProjectCompetitorDomains({
      organizationId: TURF_ORG,
      projectId: TURF_PROJECT,
      targetDomain: TARGET_DOMAIN,
      explicitCompetitorDomains: [],
    });
    expect(res.status).toBe("resolved");
    expect(res.source).toBe("mangools_cache");
    expect(res.domains).toEqual(["turf-egypt.com"]);
  });

  it("resolves the turf project's competitors from D1 competitor_snapshots", async () => {
    seedCompetitorSnapshotRow({
      projectId: TURF_PROJECT,
      items: [
        { main_domain: "turf-egypt.com" },
        { domain: "www.turf-ms.com" },
        { domain: "facebook.com" },
      ],
    });
    seedCompetitorSnapshotRow({
      projectId: TURF_PROJECT,
      items: [42],
      itemsJson: "not-json{{",
    });
    const res = await resolveProjectCompetitorDomains({
      organizationId: TURF_ORG,
      projectId: TURF_PROJECT,
      targetDomain: TARGET_DOMAIN,
    });
    expect(res).toEqual({
      status: "resolved",
      source: "competitor_snapshots",
      domains: ["turf-egypt.com", "turf-ms.com"],
    });
  });

  it("resolves a different project type (SaaS/CRM) from its own competitor snapshots with zero sports assumptions", async () => {
    seedCompetitorSnapshotRow({
      projectId: OTHER_PROJECT,
      items: [
        { main_domain: "crm-master.io" },
        { main_domain: "salesflow.app" },
      ],
    });
    const res = await resolveProjectCompetitorDomains({
      organizationId: OTHER_ORG,
      projectId: OTHER_PROJECT,
      targetDomain: "crmapp.io",
    });
    expect(res.status).toBe("resolved");
    expect(res.source).toBe("competitor_snapshots");
    expect(res.domains).toEqual(["crm-master.io", "salesflow.app"]);
    // No turf/green/sports leakage whatsoever.
    expect(res.domains.join(" ")).not.toMatch(/turf|green|sports/iu);
  });

  it("resolves from project-scoped Mangools cache keys when DB has no snapshots", async () => {
    seedMangoolsCacheKeys({
      scope: TURF_SCOPE,
      competitorDomains: ["turf-egypt.com", "www.turf-ms.com"],
      targetDomain: TARGET_DOMAIN,
    });
    const res = await resolveProjectCompetitorDomains({
      organizationId: TURF_ORG,
      projectId: TURF_PROJECT,
      targetDomain: TARGET_DOMAIN,
    });
    expect(res).toEqual({
      status: "resolved",
      source: "mangools_cache",
      domains: ["turf-egypt.com", "turf-ms.com"],
    });
    // Both project-scoped prefixes were scanned.
    expect(r2Harness.listedPrefixes).toEqual(
      expect.arrayContaining([
        `dataforseo-cache/mangools:compkw:org=${TURF_ORG}:proj=${TURF_PROJECT}:`,
        `dataforseo-cache/mangools:gap:org=${TURF_ORG}:proj=${TURF_PROJECT}:`,
      ]),
    );
  });

  it("parses competitor domains from gap cache keys (target excluded, comps kept)", async () => {
    seedMangoolsCacheKeys({
      scope: TURF_SCOPE,
      competitorDomains: [],
    });
    dbHarness.stores.competitor_snapshots = [];
    r2Harness.keys.clear();
    r2Harness.keys.add(
      `dataforseo-cache/${buildKeywordGapCacheKey({
        targetDomain: TARGET_DOMAIN,
        competitorDomains: ["turf-egypt.com", "turf-ms.com"],
        locationCode: 2818,
        languageCode: "ar",
        ...TURF_SCOPE,
      })}`,
    );
    const res = await resolveProjectCompetitorDomains({
      organizationId: TURF_ORG,
      projectId: TURF_PROJECT,
      targetDomain: TARGET_DOMAIN,
    });
    expect(res).toEqual({
      status: "resolved",
      source: "mangools_cache",
      domains: ["turf-egypt.com", "turf-ms.com"],
    });
  });

  it("isolates projects: Project B never receives Project A's DB or R2 competitors", async () => {
    seedCompetitorSnapshotRow({
      projectId: TURF_PROJECT,
      items: [{ main_domain: "turf-egypt.com" }],
    });
    seedMangoolsCacheKeys({
      scope: TURF_SCOPE,
      competitorDomains: ["turf-ms.com"],
      targetDomain: TARGET_DOMAIN,
    });
    const resB = await resolveProjectCompetitorDomains({
      organizationId: OTHER_ORG,
      projectId: OTHER_PROJECT,
      targetDomain: "crmapp.io",
    });
    expect(resB).toEqual({
      status: "unavailable",
      source: "none",
      domains: [],
      reason: "No competitor domains configured or cached for this project.",
    });
    // Every scan was scoped to Project B's own org/project pair.
    for (const prefix of r2Harness.listedPrefixes) {
      expect(prefix).toContain(`org=${OTHER_ORG}:proj=${OTHER_PROJECT}:`);
    }

    const resA = await resolveProjectCompetitorDomains({
      organizationId: TURF_ORG,
      projectId: TURF_PROJECT,
      targetDomain: TARGET_DOMAIN,
    });
    expect(resA.status).toBe("resolved");
    expect(resA.source).toBe("competitor_snapshots");
    expect(resA.domains).toEqual(["turf-egypt.com"]);
  });

  it("resolves competitors from SAM project memory cues (Arabic) and client profile notes", async () => {
    dbHarness.stores.sam_project_memory.push({
      projectId: TURF_PROJECT,
      label: "research_log",
      content:
        "العميل ذكر أن أفضل منافسين هما turf-egypt.com و turf-ms.com في سوق الملاعب.",
      updatedAt: "2026-11-21T00:00:00.000Z",
    });
    dbHarness.stores.project_client_profiles.push({
      projectId: TURF_PROJECT,
      notes: "Competitors: turf-net.com, see google.com for rankings.",
    });
    const res = await resolveProjectCompetitorDomains({
      organizationId: TURF_ORG,
      projectId: TURF_PROJECT,
      targetDomain: TARGET_DOMAIN,
    });
    expect(res).toEqual({
      status: "resolved",
      source: "sam_memory",
      domains: ["turf-egypt.com", "turf-ms.com", "turf-net.com"],
    });
  });

  it("does not treat uncued domains in SAM memory as competitors", async () => {
    dbHarness.stores.sam_project_memory.push({
      projectId: TURF_PROJECT,
      label: "research_log",
      content: "Reference site turf-egypt.com has good content ideas.",
      updatedAt: "2026-11-21T00:00:00.000Z",
    });
    const res = await resolveProjectCompetitorDomains({
      organizationId: TURF_ORG,
      projectId: TURF_PROJECT,
      targetDomain: TARGET_DOMAIN,
    });
    expect(res).toEqual({
      status: "unavailable",
      source: "none",
      domains: [],
      reason: "No competitor domains configured or cached for this project.",
    });
  });

  it("returns explicit unavailable with no domains when the project has none", async () => {
    const res = await resolveProjectCompetitorDomains({
      organizationId: OTHER_ORG,
      projectId: OTHER_PROJECT,
      targetDomain: "crmapp.io",
    });
    expect(res).toEqual({
      status: "unavailable",
      source: "none",
      domains: [],
      reason: "No competitor domains configured or cached for this project.",
    });
  });

  it("is cache-only: never issues any network fetch", async () => {
    seedCompetitorSnapshotRow({
      projectId: TURF_PROJECT,
      items: [{ main_domain: "turf-egypt.com" }],
    });
    seedMangoolsCacheKeys({
      scope: OTHER_SCOPE,
      competitorDomains: ["crm-master.io"],
      targetDomain: "crmapp.io",
    });
    dbHarness.stores.sam_project_memory.push({
      projectId: OTHER_PROJECT,
      label: "memory",
      content: "Competitors: salesflow.app",
      updatedAt: "2026-11-21T00:00:00.000Z",
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      await resolveProjectCompetitorDomains({
        organizationId: TURF_ORG,
        projectId: TURF_PROJECT,
        targetDomain: TARGET_DOMAIN,
      });
      await resolveProjectCompetitorDomains({
        organizationId: OTHER_ORG,
        projectId: OTHER_PROJECT,
        targetDomain: "crmapp.io",
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/* ------------------------------------------------------------------ */
/*  Production source guard: no hardcoded competitor fallback          */
/* ------------------------------------------------------------------ */

describe("production sources contain no hardcoded egy-green.com fallback", () => {
  function collectTsFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name.startsWith("."))
          continue;
        out.push(...collectTsFiles(full));
      } else if (
        /\.(ts|tsx)$/u.test(entry.name) &&
        !/\.test\.(ts|tsx)$/u.test(entry.name)
      ) {
        out.push(full);
      }
    }
    return out;
  }

  it("no non-test production .ts/.tsx file mentions egy-green.com", () => {
    const srcDir = join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "..",
      "..",
      "..",
    );
    for (const file of collectTsFiles(srcDir)) {
      const contents = readFileSync(file, "utf8");
      expect(contents, `${file} hardcodes egy-green.com`).not.toContain(
        "egy-green.com",
      );
    }
  });
});
