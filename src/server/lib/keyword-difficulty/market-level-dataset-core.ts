/**
 * Deterministic offline Validation Dataset Tooling — core schemas/helpers.
 * No network/AI calls, no fabricated evidence, and Cohort-60 contamination rejection.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { normalizeMarketKdKeyword } from "./market-level-kd-contract";
import { NATIVE_KD_VALIDATION_COHORT_60 } from "./native-kd-validation-cohort";

export const countryCodeSchema = z.enum(["EG", "SA"]);
export const languageCodeSchema = z.enum(["ar", "en"]);
export const locationCodeSchema = z.union([z.literal(2818), z.literal(2682)]);
export const intentSchema = z.enum([
  "informational",
  "commercial",
  "transactional",
]);
export const dataOriginSchema = z.enum([
  "genuine_candidate",
  "synthetic_test_fixture",
]);

export const marketStudyCandidateSchema = z.strictObject({
  candidateId: z.string().trim().min(1),
  keyword: z.string().trim().min(1).max(240),
  countryCode: countryCodeSchema,
  locationCode: locationCodeSchema,
  languageCode: languageCodeSchema,
  searchEngine: z.literal("google").default("google"),
  device: z.enum(["desktop", "mobile", "unspecified"]).default("unspecified"),
  industry: z.string().trim().min(1),
  declaredIntent: intentSchema,
  competitionStratum: z.enum(["weak", "moderate", "strong"]),
  tailTier: z.enum(["head", "mid_tail", "long_tail"]),
  queryShape: z.enum([
    "arabic_primary",
    "english",
    "mixed_transliterated",
    "negated",
    "brand",
  ]),
  clusterGroupId: z.string().trim().min(1).optional(),
  serpTopDomains: z.array(z.string().trim().min(1)).optional(),
  dataOrigin: dataOriginSchema,
});

export type MarketStudyCandidate = z.output<typeof marketStudyCandidateSchema>;
export type NormalizedMarketStudyCandidate = MarketStudyCandidate & {
  normalizedKeyword: string;
};
export type MarketDatasetPartition = "development" | "calibration" | "holdout";
export type CohortSplit = "development" | "calibration" | "final_evaluation";
export type ClusteredMarketStudyCandidate = Omit<
  NormalizedMarketStudyCandidate,
  "clusterGroupId"
> & { clusterGroupId: string };
export type PartitionedMarketStudyCase = Omit<
  NormalizedMarketStudyCandidate,
  "clusterGroupId" | "serpTopDomains"
> & {
  clusterGroupId: string;
  serpTopDomains: string[];
  partition: MarketDatasetPartition;
};

const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/u;
export function isValidIsoTimestamp(value: string): boolean {
  return ISO_TIMESTAMP_RE.test(value) && !Number.isNaN(Date.parse(value));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (!isRecord(value)) return value;
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(value).toSorted()) {
    output[key] = canonicalize(value[key]);
  }
  return output;
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function sha256Canonical(value: unknown): string {
  return createHash("sha256")
    .update(canonicalJsonStringify(value))
    .digest("hex");
}

export function createMulberry32Seeder(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function shuffleDeterministic<T>(
  items: readonly T[],
  random: () => number,
): T[] {
  const output = [...items];
  for (let i = output.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const current = output[i];
    const swap = output[j];
    if (current !== undefined && swap !== undefined) {
      output[i] = swap;
      output[j] = current;
    }
  }
  return output;
}

function cohortKey(country: string, language: string, keyword: string): string {
  return `${country}:${language}:${normalizeMarketKdKeyword(keyword, language)}`;
}

const COHORT_60_SPLIT_BY_KEY = new Map<string, CohortSplit>(
  NATIVE_KD_VALIDATION_COHORT_60.map((row) => [
    cohortKey(row.countryCode, row.hl, row.keyword),
    row.split,
  ]),
);

export function cohortSplitForKey(key: string): CohortSplit | undefined {
  return COHORT_60_SPLIT_BY_KEY.get(key);
}

export function normalizeAndDeduplicateMarketCandidates(
  rawCandidates: readonly unknown[],
) {
  const parsed = rawCandidates.map((raw) =>
    marketStudyCandidateSchema.parse(raw),
  );
  const unique = new Map<string, NormalizedMarketStudyCandidate>();
  const duplicates: {
    candidateId: string;
    duplicateOfCandidateId: string;
    dedupeKey: string;
  }[] = [];
  for (const candidate of parsed) {
    const normalizedKeyword = normalizeMarketKdKeyword(
      candidate.keyword,
      candidate.languageCode,
    );
    const key = `${candidate.countryCode}:${candidate.languageCode}:${normalizedKeyword}`;
    const existing = unique.get(key);
    if (existing) {
      duplicates.push({
        candidateId: candidate.candidateId,
        duplicateOfCandidateId: existing.candidateId,
        dedupeKey: key,
      });
    } else {
      unique.set(key, { ...candidate, normalizedKeyword });
    }
  }
  const accepted: NormalizedMarketStudyCandidate[] = [];
  const cohort60Contaminated: {
    candidateId: string;
    keyword: string;
    countryCode: "EG" | "SA";
    languageCode: "ar" | "en";
    cohortSplit: CohortSplit;
    contaminationType:
      | "legacy_cohort_60_holdout_contamination"
      | "legacy_cohort_60_other_contamination";
  }[] = [];
  for (const [key, candidate] of unique) {
    const cohortSplit = cohortSplitForKey(key);
    if (cohortSplit === undefined) {
      accepted.push(candidate);
    } else {
      cohort60Contaminated.push({
        candidateId: candidate.candidateId,
        keyword: candidate.keyword,
        countryCode: candidate.countryCode,
        languageCode: candidate.languageCode,
        cohortSplit,
        contaminationType:
          cohortSplit === "final_evaluation"
            ? "legacy_cohort_60_holdout_contamination"
            : "legacy_cohort_60_other_contamination",
      });
    }
  }
  return { accepted, duplicates, cohort60Contaminated };
}

function tokenSet(text: string): Set<string> {
  return new Set(text.split(/\s+/u).filter((token) => token.length > 0));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  const union = a.size + b.size - shared;
  return union > 0 ? shared / union : 0;
}

export function domainsOf(domains: readonly string[] | undefined): Set<string> {
  return new Set(
    (domains ?? [])
      .map((domain) => domain.trim().toLowerCase())
      .filter(Boolean),
  );
}

function sharedCount(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const item of a) if (b.has(item)) shared += 1;
  return shared;
}

export function assignTopicalClustersDeterministic(
  candidates: readonly NormalizedMarketStudyCandidate[],
  options?: { tokenJaccardThreshold?: number; minSharedSerpDomains?: number },
): ClusteredMarketStudyCandidate[] {
  const jaccardThreshold = options?.tokenJaccardThreshold ?? 0.5;
  const minSharedDomains = options?.minSharedSerpDomains ?? 3;
  const parent = candidates.map((_, index) => index);
  const find = (start: number): number => {
    let current = start;
    while (parent[current] !== current) {
      const next = parent[current] ?? current;
      parent[current] = parent[next] ?? next;
      current = next;
    }
    return current;
  };
  const union = (first: number, second: number): void => {
    const a = find(first);
    const b = find(second);
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
  };
  const tokens = candidates.map((item) => tokenSet(item.normalizedKeyword));
  const domains = candidates.map((item) => domainsOf(item.serpTopDomains));
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      if (candidates[i].clusterGroupId || candidates[j].clusterGroupId)
        continue;
      const sameTopic = jaccard(tokens[i], tokens[j]) >= jaccardThreshold;
      const sameDomains =
        minSharedDomains > 0 &&
        sharedCount(domains[i], domains[j]) >= minSharedDomains;
      if (sameTopic || sameDomains) union(i, j);
    }
  }
  const components = new Map<number, number[]>();
  candidates.forEach((candidate, index) => {
    if (candidate.clusterGroupId) return;
    const root = find(index);
    const members = components.get(root) ?? [];
    members.push(index);
    components.set(root, members);
  });
  const ordered = [...components.values()]
    .map((members) =>
      members.toSorted((a, b) =>
        candidates[a].candidateId.localeCompare(candidates[b].candidateId),
      ),
    )
    .toSorted((a, b) =>
      candidates[a[0]].candidateId.localeCompare(candidates[b[0]].candidateId),
    );
  const used = new Set(
    candidates.flatMap((item) =>
      item.clusterGroupId ? [item.clusterGroupId] : [],
    ),
  );
  const assigned = new Map<number, string>();
  let next = 1;
  for (const members of ordered) {
    let groupId = `cluster-${String(next).padStart(4, "0")}`;
    while (used.has(groupId)) {
      next += 1;
      groupId = `cluster-${String(next).padStart(4, "0")}`;
    }
    used.add(groupId);
    next += 1;
    for (const member of members) assigned.set(member, groupId);
  }
  return candidates.map((item, index) => ({
    ...item,
    clusterGroupId:
      item.clusterGroupId ??
      assigned.get(index) ??
      `cluster-${String(index + 1).padStart(4, "0")}`,
  }));
}
