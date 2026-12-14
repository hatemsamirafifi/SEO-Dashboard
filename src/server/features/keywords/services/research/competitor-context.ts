import { env } from "cloudflare:workers";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";

/**
 * Project-isolated competitor context resolution.
 *
 * Competitor domains feed the cached Mangools competitor-keywords and
 * keyword-gap hydration in `unified-discovery`. Resolution is strictly
 * scoped to the requesting (organizationId, projectId) pair and ONLY reads
 * local state — an R2 cache key scan, D1 rows, and explicit user input.
 * It NEVER calls a paid provider and NEVER falls back to another project's
 * competitors or any hardcoded domain.
 *
 * Untrusted-input trust boundaries are guarded with Zod (`itemsJson` values);
 * every source fails safe to "unavailable" instead of erroring.
 */

export type CompetitorContextStatus = "resolved" | "unavailable";

export type CompetitorContextSource =
  | "explicit"
  | "competitor_snapshots"
  | "mangools_cache"
  | "sam_memory"
  | "none";

export type CompetitorContext = {
  status: CompetitorContextStatus;
  source: CompetitorContextSource;
  domains: string[];
  reason?: string;
};

/** Upper bound so downstream cache lookups stay bounded. */
const MAX_COMPETITOR_DOMAINS = 10;

/**
 * Web reference / social / wiki domains that commonly appear in project notes
 * but are never a client's actual competitors in keyword-gap workflows.
 * Deliberately minimal — no commercial brands.
 */
const NOISE_DOMAINS = new Set([
  "google.com",
  "googleapis.com",
  "youtube.com",
  "facebook.com",
  "instagram.com",
  "linkedin.com",
  "twitter.com",
  "x.com",
  "tiktok.com",
  "pinterest.com",
  "reddit.com",
  "wikipedia.org",
  "quora.com",
]);

/**
 * File-name extensions that surface when free-text scanning ("competitors.json",
 * "market-snapshot.xml"). Not valid TLDs for registrable domains.
 */
const FILE_EXTENSION_TLDS = new Set([
  "json",
  "jsonld",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "ts",
  "php",
  "txt",
  "csv",
  "md",
  "pdf",
  "yaml",
  "yml",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "webp",
  "avif",
]);

/**
 * Normalize a raw domain-ish string into a bare registrable host:
 * lowercase, strip scheme/credentials/path/query/port/trailing dots, and
 * strip a leading "www.". Returns null for anything that is not a valid
 * hostname (single-label tokens, IP literals, unicode/IDN hosts, file names
 * like "items.json").
 */
export function normalizeCompetitorDomain(rawInput: string): string | null {
  let value = rawInput.trim().toLowerCase();
  if (!value) return null;

  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, ""); // scheme
  const atSign = value.indexOf("@");
  if (atSign >= 0) value = value.slice(atSign + 1); // user info
  value = (value.split(/[/?#\\ \t]/)[0] ?? "").trim(); // path/query/hash/space
  value = value.replace(/:\d{1,5}$/, ""); // port
  value = value.replace(/\.+$/, ""); // trailing dots
  value = value.replace(/^www\./, ""); // www alias

  if (!value.includes(".")) return null; // single-label token ("competitors")
  if (value.length < 4 || value.length > 253) return null;
  if (value.includes(":")) return null; // IPv6 literal or malformed host

  const labels = value.split(".");
  const tld = labels[labels.length - 1] ?? "";
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) return null;
    if (!/^[a-z0-9-]+$/.test(label)) return null; // rejects unicode/IDN, "_"
    if (label.startsWith("-") || label.endsWith("-")) return null;
  }
  // IPv4 literals end in a numeric label → rejected here ("IPs are invalid
  // competitor domains"); file-name suffixes ("items.json") rejected as well.
  if (!/^[a-z]{2,24}$/.test(tld)) return null;
  if (FILE_EXTENSION_TLDS.has(tld)) return null;

  return value;
}

/**
 * Validate + dedupe a list of candidate domains, excluding the project's own
 * target domain, noise reference domains, and duplicates (same host with or
 * without "www.").
 */
export function dedupeNormalizedCompetitorDomains(
  candidates: readonly string[],
  targetDomain?: string | null,
): string[] {
  const target = normalizeCompetitorDomain(targetDomain ?? "");
  const out: string[] = [];
  for (const candidate of candidates) {
    const domain = normalizeCompetitorDomain(candidate);
    if (!domain) continue;
    if (target && domain === target) continue;
    if (NOISE_DOMAINS.has(domain)) continue;
    if (out.includes(domain)) continue;
    out.push(domain);
  }
  return out.slice(0, MAX_COMPETITOR_DOMAINS);
}

/* ------------------------------------------------------------------ */
/*  Source 2: D1 competitor_snapshots                                  */
/* ------------------------------------------------------------------ */

const snapshotItemSchema = z.record(z.string(), z.unknown());
const snapshotItemsJsonSchema = z.union([
  z.array(snapshotItemSchema),
  z
    .object({ items: z.array(snapshotItemSchema) })
    .passthrough()
    .transform((v) => v.items),
]);

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

/**
 * Extract competitor domains from one parsed `competitor_snapshots.itemsJson`
 * payload (DataForSEO SERP-competitor items: `main_domain`, `domain`, `url`).
 */
export function extractCompetitorDomainsFromSnapshotItems(
  parsedItemsJson: unknown,
  targetDomain?: string | null,
): string[] {
  const items = snapshotItemsJsonSchema.safeParse(parsedItemsJson);
  if (!items.success) return [];
  const bounded = items.data.slice(0, 100);
  const candidates: string[] = [];
  for (const item of bounded) {
    const fromField =
      readString(item["main_domain"]) ?? readString(item["domain"]);
    if (fromField) {
      candidates.push(fromField);
      continue;
    }
    const url = readString(item["url"]);
    if (!url) continue;
    try {
      const parsedUrl = new URL(url);
      if (parsedUrl.hostname) candidates.push(parsedUrl.hostname);
    } catch {
      // ignore malformed URLs
    }
  }
  return dedupeNormalizedCompetitorDomains(candidates, targetDomain);
}

async function queryCompetitorSnapshotItemsJson(
  projectId: string,
): Promise<string[]> {
  const [{ db }, schema] = await Promise.all([
    import("@/db"),
    import("@/db/schema"),
  ]);
  const rows = await db
    .select({ itemsJson: schema.competitorSnapshots.itemsJson })
    .from(schema.competitorSnapshots)
    .where(eq(schema.competitorSnapshots.projectId, projectId))
    .orderBy(desc(schema.competitorSnapshots.fetchedAt))
    .limit(20);
  return rows.map((row) => row.itemsJson);
}

/* ------------------------------------------------------------------ */
/*  Source 3: project-scoped R2 Mangools cache keys                    */
/* ------------------------------------------------------------------ */

type CachedR2ListBucket = {
  list?: (input: {
    prefix: string;
    limit?: number;
    cursor?: string;
  }) => Promise<{ objects: Array<{ key: string }>; truncated?: boolean }>;
};

const MANGOOLS_CACHE_PREFIX = "dataforseo-cache/";

async function listScopedMangoolsCacheKeys(input: {
  organizationId: string;
  projectId: string;
}): Promise<{ compkwKeys: string[]; gapKeys: string[] }> {
  // R2 binding is optional in unit-test runtimes; missing list support fails
  // safe to an empty scan (never an error thrown at the caller).
  const bucket = (env as unknown as { R2?: CachedR2ListBucket }).R2;
  if (!bucket?.list) return { compkwKeys: [], gapKeys: [] };

  const compkwPrefix = `${MANGOOLS_CACHE_PREFIX}mangools:compkw:org=${input.organizationId}:proj=${input.projectId}:`;
  const gapPrefix = `${MANGOOLS_CACHE_PREFIX}mangools:gap:org=${input.organizationId}:proj=${input.projectId}:`;

  let compkwObjects: Array<{ key: string }> = [];
  let gapObjects: Array<{ key: string }> = [];
  try {
    const [compkwPage, gapPage] = await Promise.all([
      bucket.list({ prefix: compkwPrefix, limit: 200 }),
      bucket.list({ prefix: gapPrefix, limit: 200 }),
    ]);
    compkwObjects = compkwPage.objects ?? [];
    gapObjects = gapPage.objects ?? [];
  } catch {
    return { compkwKeys: [], gapKeys: [] };
  }
  return {
    compkwKeys: compkwObjects
      .filter((obj) => obj.key.startsWith(compkwPrefix))
      .map((obj) => obj.key),
    gapKeys: gapObjects
      .filter((obj) => obj.key.startsWith(gapPrefix))
      .map((obj) => obj.key),
  };
}

/**
 * `mangools:compkw:org=X:proj=Y:acct=A:LOC:LANG:DOMAIN:PAGE` — the competitor
 * domain is the second-to-last segment (last is the page number).
 */
function parseCompkwKeyDomain(key: string, prefix: string): string | null {
  const rest = key.slice(prefix.length);
  const firstColon = rest.indexOf(":"); // skip "acct=..." fingerprint segment
  if (firstColon < 0) return null;
  const segments = rest.slice(firstColon + 1).split(":"); // LOC:LANG:DOMAIN:PAGE
  if (segments.length < 3) return null;
  return segments[segments.length - 2] ?? null;
}

/**
 * `mangools:gap:org=X:proj=Y:acct=A:LOC:LANG:TARGET:vs:COMP1,COMP2` — the
 * competitor domains follow the ":vs:" marker, comma-separated.
 */
function parseGapKeyCompetitorDomains(key: string, prefix: string): string[] {
  const rest = key.slice(prefix.length);
  const vsIndex = rest.indexOf(":vs:");
  if (vsIndex < 0) return [];
  return rest
    .slice(vsIndex + 4)
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/* ------------------------------------------------------------------ */
/*  Source 4: SAM project memory + client profile notes               */
/* ------------------------------------------------------------------ */

/**
 * Competitor-cue words: a domain only counts as a competitor when the
 * surrounding clause/line explicitly names it as one. Sector words and
 * bare domains without cues are deliberately ignored.
 */
const COMPETITOR_CUE_PATTERN =
  /(?:\bcompetitors?\b)|(?:\bcompeting\b)|(?:\bversus\b)|(?:\bvs\b)|منافس|المنافسين|المنافسة|منافسين|منافسة/u;

/** Clause separators: never split on "-" or "." (both appear in domains). */
const CLAUSE_SPLIT_PATTERN = /[\n\r،؛;|•*,\t]+/u;

const DOMAIN_TOKEN_PATTERN =
  /[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/giu;

export function extractCompetitorDomainsFromText(
  text: string,
  targetDomain?: string | null,
): string[] {
  if (!text) return [];
  const clauses = text.split(CLAUSE_SPLIT_PATTERN);
  const candidates: string[] = [];
  for (const clause of clauses) {
    if (!COMPETITOR_CUE_PATTERN.test(clause.toLowerCase())) continue;
    for (const token of clause.matchAll(DOMAIN_TOKEN_PATTERN)) {
      candidates.push(token[0] ?? "");
    }
  }
  return dedupeNormalizedCompetitorDomains(candidates, targetDomain);
}

async function queryProjectContextTexts(input: {
  projectId: string;
}): Promise<Array<{ label: string; content: string }>> {
  const [{ db }, schema] = await Promise.all([
    import("@/db"),
    import("@/db/schema"),
  ]);
  const [memoryRows, profileRows] = await Promise.all([
    db
      .select({
        label: schema.samProjectMemory.label,
        content: schema.samProjectMemory.content,
      })
      .from(schema.samProjectMemory)
      .where(eq(schema.samProjectMemory.projectId, input.projectId))
      .orderBy(desc(schema.samProjectMemory.updatedAt))
      .limit(20),
    db
      .select({ notes: schema.projectClientProfiles.notes })
      .from(schema.projectClientProfiles)
      .where(eq(schema.projectClientProfiles.projectId, input.projectId))
      .limit(1),
  ]);
  return [
    ...memoryRows.map((row) => ({ label: row.label, content: row.content })),
    ...profileRows
      .filter((row) => row.notes)
      .map((row) => ({ label: "", content: row.notes ?? "" })),
  ];
}

/* ------------------------------------------------------------------ */
/*  Orchestrator                                                       */
/* ------------------------------------------------------------------ */

/**
 * Resolve the competitor domains for ONE project, cache-only. Selection order:
 * explicit user input → D1 competitor snapshots → project-scoped Mangools R2
 * cache keys → SAM memory / client-profile competitor cues → unavailable.
 */
export async function resolveProjectCompetitorDomains(input: {
  organizationId: string;
  projectId: string;
  targetDomain?: string | null;
  explicitCompetitorDomains?: string[] | null;
}): Promise<CompetitorContext> {
  const targetDomain = normalizeCompetitorDomain(input.targetDomain ?? "");
  const explicitCandidates = input.explicitCompetitorDomains ?? [];

  // 1) Explicit user-supplied competitor domains take precedence.
  if (explicitCandidates.length > 0) {
    const explicitDomains = dedupeNormalizedCompetitorDomains(
      explicitCandidates,
      targetDomain,
    );
    if (explicitDomains.length > 0) {
      return {
        status: "resolved",
        source: "explicit",
        domains: explicitDomains,
      };
    }
    return {
      status: "unavailable",
      source: "explicit",
      domains: [],
      reason:
        "No valid competitor domains supplied: every input was invalid or matched this project's target domain.",
    };
  }

  // 2) Latest D1 competitor snapshots for this project only.
  try {
    const itemsJsonRows = await queryCompetitorSnapshotItemsJson(
      input.projectId,
    );
    for (const itemsJson of itemsJsonRows) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(itemsJson);
      } catch {
        continue;
      }
      const domains = extractCompetitorDomainsFromSnapshotItems(
        parsed,
        targetDomain,
      );
      if (domains.length > 0) {
        return {
          status: "resolved",
          source: "competitor_snapshots",
          domains,
        };
      }
    }
  } catch {
    // fail safe: fall through to the next source
  }

  // 3) Project-scoped Mangools cache keys (compkw + gap) in R2.
  try {
    const { compkwKeys, gapKeys } = await listScopedMangoolsCacheKeys({
      organizationId: input.organizationId,
      projectId: input.projectId,
    });
    const compkwPrefix = `${MANGOOLS_CACHE_PREFIX}mangools:compkw:org=${input.organizationId}:proj=${input.projectId}:`;
    const gapPrefix = `${MANGOOLS_CACHE_PREFIX}mangools:gap:org=${input.organizationId}:proj=${input.projectId}:`;
    const candidates = [
      ...compkwKeys.flatMap(
        (key) => parseCompkwKeyDomain(key, compkwPrefix) ?? [],
      ),
      ...gapKeys.flatMap((key) => parseGapKeyCompetitorDomains(key, gapPrefix)),
    ];
    const domains = dedupeNormalizedCompetitorDomains(candidates, targetDomain);
    if (domains.length > 0) {
      return { status: "resolved", source: "mangools_cache", domains };
    }
  } catch {
    // fail safe: fall through to the next source
  }

  // 4) SAM project memory & client profile — explicit competitor cues only.
  try {
    const texts = await queryProjectContextTexts({
      projectId: input.projectId,
    });
    const candidates: string[] = [];
    for (const row of texts) {
      const domains = extractCompetitorDomainsFromText(
        row.content,
        targetDomain,
      );
      if (domains.length > 0) {
        candidates.push(...domains);
        continue;
      }
      // Rows whose own label names competitors (e.g. "competitor_analysis")
      // count their content domains in full.
      if (COMPETITOR_CUE_PATTERN.test(row.label.toLowerCase())) {
        for (const token of row.content.matchAll(DOMAIN_TOKEN_PATTERN)) {
          candidates.push(token[0] ?? "");
        }
      }
    }
    const domains = dedupeNormalizedCompetitorDomains(candidates, targetDomain);
    if (domains.length > 0) {
      return { status: "resolved", source: "sam_memory", domains };
    }
  } catch {
    // fail safe
  }

  // 5) Explicitly unavailable — never another project's data, never hardcoded.
  return {
    status: "unavailable",
    source: "none",
    domains: [],
    reason: "No competitor domains configured or cached for this project.",
  };
}
