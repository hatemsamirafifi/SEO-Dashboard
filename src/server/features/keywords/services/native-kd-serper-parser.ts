/**
 * Resilient Serper organic SERP fetcher and parser for Native KD v2.
 *
 * Enforces durable quota reservations cleanly on malformed JSON / HTTP errors,
 * validates and canonicalizes URLs (rejecting invalid/non-http(s) links and
 * collapsing canonical duplicates), preserves valid finite ranking positions
 * without rank collisions, and marks observed SERP features without fabricating
 * `explicitly_absent`.
 */
import { z } from "zod";
import { LOCATIONS } from "@/shared/keyword-locations";
import {
  type NativeKdV2Input,
  type SerpFeatureProvenanceState,
} from "@/server/lib/keyword-difficulty/native-kd-v2-models";
import { normalizeNativeKdText } from "@/server/lib/keyword-difficulty/native-kd-v2-arabic";
import { normalizeUrlEvidenceKey } from "@/server/lib/keyword-difficulty/url-normalizer";
import {
  buildSerperAccountHash,
  commitSerperReservation,
  computeSerperRequestHash,
  enforceSerperRateSpacing,
  hasVerifiedSerperNonChargeEvidence,
  markSerperReservationUncertain,
  releaseSerperReservation,
  reserveSerperCredits,
} from "@/server/lib/serper/credits";

export type SerpRow = {
  rank: number;
  url: string;
  title: string | null;
  canonicalUrl: string;
};

export type SerpRowDiagnostics = {
  nonOrganicSkipped: number;
  invalidUrlSkipped: number;
  duplicateUrlSkipped: number;
};

const finiteNumberOrUndefined = () =>
  z
    .unknown()
    .transform((value) =>
      typeof value === "number" && Number.isFinite(value) ? value : undefined,
    )
    .optional();

const serperOrganicItemSchema = z.looseObject({
  position: finiteNumberOrUndefined(),
  link: z.string().nullish(),
  url: z.string().nullish(),
  title: z.string().nullish(),
  type: z.string().nullish(),
});

const serperBodySchema = z.looseObject({
  organic: z.array(serperOrganicItemSchema).nullish(),
  credits: finiteNumberOrUndefined().nullish(),
  ads: z.unknown().nullish(),
  answerBox: z.unknown().nullish(),
  answer_box: z.unknown().nullish(),
  knowledgeGraph: z.unknown().nullish(),
  knowledge_graph: z.unknown().nullish(),
  shopping: z.unknown().nullish(),
  places: z.unknown().nullish(),
  aiOverview: z.unknown().nullish(),
  ai_overview: z.unknown().nullish(),
});

type SerperBody = z.infer<typeof serperBodySchema>;

function isNonEmptySerpFeature(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  if (typeof value === "string") return value.trim().length > 0;
  return false;
}

export function extractSerpFeatureProvenance(
  body: SerperBody,
): NativeKdV2Input["serpFeatureProvenance"] {
  const detected: SerpFeatureProvenanceState = "detected";
  const unverified: SerpFeatureProvenanceState = "unverified";
  const anyPresent = (...values: unknown[]) =>
    values.some(isNonEmptySerpFeature);
  return {
    ads: anyPresent(body.ads) ? detected : unverified,
    aiOverview: anyPresent(body.aiOverview, body.ai_overview)
      ? detected
      : unverified,
    localPack: anyPresent(body.places) ? detected : unverified,
    shopping: anyPresent(body.shopping) ? detected : unverified,
    featuredSnippet: anyPresent(body.answerBox, body.answer_box)
      ? detected
      : unverified,
    knowledgeGraph: anyPresent(body.knowledgeGraph, body.knowledge_graph)
      ? detected
      : unverified,
  };
}

function toFiniteRankSlot(position: number | undefined): number | null {
  if (position === undefined || !Number.isFinite(position)) return null;
  if (position < 1 || position > 20) return null;
  return Math.round(position);
}

export function buildSerpRows(
  body: SerperBody,
  diagnostics?: SerpRowDiagnostics,
): {
  rows: SerpRow[];
  serpFeatureProvenance: NativeKdV2Input["serpFeatureProvenance"];
} {
  const seenCanonicalUrls = new Set<string>();
  const candidates: {
    url: string;
    canonicalUrl: string;
    title: string | null;
    preferredRank: number | null;
  }[] = [];

  for (const item of body.organic ?? []) {
    const explicitType =
      typeof item.type === "string" ? item.type.trim().toLowerCase() : "";
    if (explicitType && explicitType !== "organic") {
      if (diagnostics) diagnostics.nonOrganicSkipped += 1;
      continue;
    }
    const candidateUrl =
      (typeof item.link === "string" ? item.link : undefined) ??
      (typeof item.url === "string" ? item.url : undefined) ??
      "";
    const evidence = normalizeUrlEvidenceKey(candidateUrl);
    if (!evidence.valid || !evidence.canonicalUrl) {
      if (diagnostics) diagnostics.invalidUrlSkipped += 1;
      continue;
    }
    if (seenCanonicalUrls.has(evidence.canonicalUrl)) {
      if (diagnostics) diagnostics.duplicateUrlSkipped += 1;
      continue;
    }
    seenCanonicalUrls.add(evidence.canonicalUrl);
    candidates.push({
      url: evidence.canonicalUrl,
      canonicalUrl: evidence.canonicalUrl,
      title:
        typeof item.title === "string" && item.title.trim().length > 0
          ? item.title.trim()
          : null,
      preferredRank: toFiniteRankSlot(item.position),
    });
    if (candidates.length >= 20) break;
  }

  const occupiedRanks = new Set<number>();
  const tentativeRanks: (number | null)[] = candidates.map(() => null);
  candidates.forEach((candidate, index) => {
    const rank = candidate.preferredRank;
    if (rank === null || occupiedRanks.has(rank)) return;
    occupiedRanks.add(rank);
    tentativeRanks[index] = rank;
  });

  let nextFreeRank = 1;
  const rows: SerpRow[] = candidates.map((candidate, index) => {
    let rank = tentativeRanks[index];
    if (rank === null) {
      while (occupiedRanks.has(nextFreeRank)) nextFreeRank += 1;
      rank = nextFreeRank;
      occupiedRanks.add(rank);
      nextFreeRank += 1;
    }
    return {
      rank,
      url: candidate.url,
      title: candidate.title,
      canonicalUrl: candidate.canonicalUrl,
    };
  });
  rows.sort((a, b) => a.rank - b.rank);
  return { rows, serpFeatureProvenance: extractSerpFeatureProvenance(body) };
}

export async function fetchSerperOrganic(opts: {
  keyword: string;
  locationCode: 2818 | 2682;
  languageCode: "ar" | "en";
  organizationId: string;
  projectId: string;
  apiKey: string;
  creditSettings: Partial<{
    dailyLimit: number;
    monthlyLimit: number;
    maxRequestsPerAction: number;
  }>;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{
  rows: SerpRow[];
  serpFeatureProvenance: NativeKdV2Input["serpFeatureProvenance"];
  diagnostics: SerpRowDiagnostics;
}> {
  const accountHash = buildSerperAccountHash(opts.apiKey);
  const reservation = await reserveSerperCredits({
    organizationId: opts.organizationId,
    projectId: opts.projectId,
    accountHash,
    operationType: "google_search",
    units: 1,
    requestFingerprint: computeSerperRequestHash({
      op: "native_kd",
      loc: opts.locationCode,
      lang: opts.languageCode,
      q: normalizeNativeKdText(opts.keyword),
    }),
    creditSettings: opts.creditSettings,
  });
  await enforceSerperRateSpacing(accountHash, "search", 1000);
  const doFetch =
    opts.fetchFn ??
    ((u: RequestInfo | URL, init?: RequestInit) => fetch(u, init));
  let res: Response;
  let text = "";
  try {
    res = await doFetch("https://google.serper.dev/search", {
      method: "POST",
      headers: { "X-API-KEY": opts.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        q: opts.keyword,
        gl: opts.locationCode === 2818 ? "eg" : "sa",
        hl: opts.languageCode,
        location: LOCATIONS[opts.locationCode] ?? "Egypt",
        num: 10,
        page: 1,
      }),
      signal: opts.signal,
    });
    text = await res.text();
  } catch (err) {
    const reason = opts.signal?.aborted
      ? "Aborted during HTTP request"
      : err instanceof Error
        ? err.message
        : "Network error";
    await markSerperReservationUncertain({ reservation, reason });
    throw err;
  }
  if (!res.ok) {
    if (
      hasVerifiedSerperNonChargeEvidence({ status: res.status, body: text })
    ) {
      await releaseSerperReservation(
        reservation.id,
        `HTTP ${res.status} non-charge`,
      );
    } else {
      await markSerperReservationUncertain({
        reservation,
        reason: `HTTP ${res.status}`,
      });
    }
    throw new Error(`Serper returned HTTP ${res.status}`);
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text) as unknown;
  } catch {
    await markSerperReservationUncertain({
      reservation,
      reason: "Malformed Serper JSON",
    });
    throw new Error("Malformed Serper JSON response");
  }
  const parsed = serperBodySchema.safeParse(parsedJson);
  if (!parsed.success) {
    await markSerperReservationUncertain({
      reservation,
      reason: "Malformed Serper JSON",
    });
    throw new Error("Malformed Serper JSON response");
  }
  await commitSerperReservation({
    reservation,
    summary: `Native KD search: ${opts.keyword}`,
    providerReportedCredits: parsed.data.credits ?? 1,
  });
  const diagnostics: SerpRowDiagnostics = {
    nonOrganicSkipped: 0,
    invalidUrlSkipped: 0,
    duplicateUrlSkipped: 0,
  };
  const { rows, serpFeatureProvenance } = buildSerpRows(
    parsed.data,
    diagnostics,
  );
  return { rows, serpFeatureProvenance, diagnostics };
}
