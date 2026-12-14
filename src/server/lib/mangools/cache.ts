/* eslint-disable eslint/max-lines */
/* eslint-disable @typescript-eslint/no-extraneous-class */
import { createHash } from "node:crypto";
import {
  deleteCached,
  getCached,
  getStaleCached,
  setCached,
} from "@/server/lib/r2-cache";
import {
  MANGOOLS_CACHE_HIT_TELEMETRY_DELTA,
  recordMangoolsCacheTelemetry,
} from "./telemetry";
import { resolveMangoolsMarket } from "./markets";
import type {
  LinkMinerOverviewResult,
  MangoolsCompetitorKeywordsResult,
  MangoolsKdCalculationResult,
  MangoolsKeywordGapResult,
  MangoolsPlatform,
  MangoolsSerpEvidenceEnvelopeV1,
  SiteProfilerOverviewResult,
  SiteProfilerSupplementKey,
} from "./types";
import {
  buildCompetitorKeywordsCacheKey,
  buildKeywordGapCacheKey,
  buildLinkMinerCacheKey,
  buildMangoolsCacheKey,
  buildMangoolsSerpEvidenceKey,
  buildSiteProfilerCacheKey,
  buildSiteProfilerSupplementCacheKey,
  MANGOOLS_CACHE_TTL_SECONDS,
  MANGOOLS_DERIVATIVE_MODEL_TRAINING_ALLOWED,
  MANGOOLS_EVIDENCE_TTL_SECONDS,
  MANGOOLS_EXTENDED_RETENTION_AUTHORIZED,
  type MangoolsCacheScope,
} from "./credits";

export type MangoolsIntelligenceType =
  | "kd_serp"
  | "linkminer"
  | "siteprofiler"
  | "siteprofiler_supplement"
  | "competitor_keywords"
  | "keyword_gap";

export type MangoolsSiteProfilerSupplementSnapshot = {
  supplement: SiteProfilerSupplementKey;
  domain: string;
  /** Raw provider payload preserved verbatim (parsed lazily by callers). */
  payload: Record<string, unknown> | null;
  fetchedAt: string;
};

export type CachedIntelligenceEnvelope<T> = {
  provider: "mangools";
  intelligenceType: MangoolsIntelligenceType;
  entityKey: string;
  organizationId?: string;
  projectId?: string;
  accountFingerprint?: string;
  locationCode?: number;
  languageCode?: string;
  device?: MangoolsPlatform | "all";
  metricValues: Record<string, number | null>;
  snapshot: T;
  fetchedAt: string;
  providerUpdatedAt?: string | null;
  expiresAt: string;
  isStale: boolean;
  /** Original acquisition cost when fetched live (always 0 on cache read responses). */
  creditsConsumed: number;
  lastReadConsumption: 0;
};

type SaveOptions = MangoolsCacheScope & {
  ttlSeconds?: number;
  actualCreditsSpent?: number;
};

function resolveSaveOptions(ttlOrOptions?: number | SaveOptions): SaveOptions {
  if (typeof ttlOrOptions === "number") {
    return { ttlSeconds: ttlOrOptions };
  }
  return ttlOrOptions ?? {};
}

async function safeGetCached(key: string): Promise<unknown> {
  try {
    return await getCached(key);
  } catch {
    return null;
  }
}

async function safeGetStaleCached(key: string): Promise<unknown> {
  try {
    return await getStaleCached(key);
  } catch {
    return null;
  }
}

/**
 * Bounded cache-hit bookkeeping (0 credits by construction). Records one
 * bounded counter delta — never a `mangools_usage_events` row — and never
 * propagates telemetry failures into the cache read path.
 */
async function recordCacheHitTelemetry(scope: {
  organizationId?: string | null;
}): Promise<void> {
  await recordMangoolsCacheTelemetry(
    scope.organizationId?.trim() || "global",
    MANGOOLS_CACHE_HIT_TELEMETRY_DELTA,
  ).catch(() => {});
}

const SECRET_KEY_RE =
  /(authorization|x-access-token|x-api-key|cookie|set-cookie|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|bearer|secret|password|passwd|credential|private[_-]?key|session[_-]?id|jwt|oauth)/i;

const SENSITIVE_QUERY_PARAM_RE =
  /^(api[_-]?key|apikey|key|token|access[_-]?token|refresh[_-]?token|auth|secret|password|passwd|sig|signature|session|session[_-]?id|cookie)$/i;

const INLINE_CREDENTIAL_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi;

function scrubSecretString(value: string): string {
  let cleaned = value.replace(INLINE_CREDENTIAL_RE, "$1 [REDACTED]");
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      let mutated = false;
      for (const key of Array.from(parsed.searchParams.keys())) {
        if (SENSITIVE_QUERY_PARAM_RE.test(key)) {
          parsed.searchParams.set(key, "REDACTED");
          mutated = true;
        }
      }
      if (mutated) cleaned = parsed.toString();
    } catch {
      // Keep string scrubbed of inline Bearer/Basic tokens if URL fails to parse
    }
  }
  return cleaned;
}

function sanitizeUnknownValue(value: unknown, depth: number): unknown {
  if (depth > 8 || value == null) return value ?? null;
  if (typeof value === "string") return scrubSecretString(value);
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeUnknownValue(entry, depth + 1));
  }
  if (typeof value === "object") {
    return sanitizeSerpProviderPayload(value, depth + 1);
  }
  return value;
}

/**
 * Deeply strip headers, tokens, cookies, secret keys, inline Bearer/Basic values,
 * and sensitive URL query parameters before storing any metadata in R2.
 */
export function sanitizeSerpProviderPayload(
  raw: unknown,
  depth = 0,
): Record<string, unknown> | null {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  if (depth > 8) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (SECRET_KEY_RE.test(key.trim())) continue;
    out[key] = sanitizeUnknownValue(value, depth);
  }
  return out;
}

function canonicalizeForHash(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalizeForHash);
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).toSorted()) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeForHash(entry);
    }
  }
  return sorted;
}

function buildConservativeProviderSummary(
  rawResponse: unknown,
  result: MangoolsKdCalculationResult,
): Record<string, unknown> {
  const scrubbed = sanitizeSerpProviderPayload(rawResponse);
  return {
    rawPayloadRetained: false,
    retentionNotice:
      "Raw provider response payload omitted under conservative retention policy; normalized structured evidence retained within bounded TTL.",
    status:
      typeof scrubbed?.status === "string" ? scrubbed.status : result.status,
    organicItemCount: result.competitorMetrics.length,
    nonOrganicItemCount: result.nonOrganicItems?.length ?? 0,
    hasRankUpdatedAt: result.rankUpdatedAt !== null,
    hasSerpFeatures: Boolean(
      result.serpFeatures && result.serpFeatures.length > 0,
    ),
    hasSearchIntent: result.searchIntent != null,
    /** Mangools API Terms do not authorize retention beyond the 24h cache window. */
    extendedRetentionBlocked: !MANGOOLS_EXTENDED_RETENTION_AUTHORIZED,
    /** Mangools API Terms do not authorize derivative model training on provider data. */
    derivativeModelTrainingBlocked: !MANGOOLS_DERIVATIVE_MODEL_TRAINING_ALLOWED,
    permittedMaxTtlSeconds: MANGOOLS_EVIDENCE_TTL_SECONDS,
  };
}

export function computeEvidenceIntegrityHash(
  payload: Omit<MangoolsSerpEvidenceEnvelopeV1, "integrityHash">,
): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalizeForHash(payload)))
    .digest("hex");
}

/**
 * Compute the effective expiration timestamp (ms) for a SERP evidence envelope.
 * While `MANGOOLS_EXTENDED_RETENTION_AUTHORIZED` is false, legacy envelopes
 * stored with a 30-day `expiresAt` are capped to `fetchTimestamp + 24h`
 * without mutating the stored envelope or invalidating its integrity hash.
 */
export function computeEffectiveEvidenceExpiryMs(
  envelope: Pick<
    MangoolsSerpEvidenceEnvelopeV1,
    "fetchTimestamp" | "expiresAt"
  >,
): number | null {
  const storedExpiresMs = Date.parse(envelope.expiresAt);
  if (!Number.isFinite(storedExpiresMs)) return null;
  if (MANGOOLS_EXTENDED_RETENTION_AUTHORIZED) return storedExpiresMs;

  const fetchMs = Date.parse(envelope.fetchTimestamp);
  if (!Number.isFinite(fetchMs)) return null;

  const policyCapMs = fetchMs + MANGOOLS_EVIDENCE_TTL_SECONDS * 1000;
  return Math.min(storedExpiresMs, policyCapMs);
}

function isEnvelopeBeyondEvidenceWindow(
  fetchedAt: string | null | undefined,
  expiresAt: string | null | undefined,
  nowMs: number,
): boolean {
  if (MANGOOLS_EXTENDED_RETENTION_AUTHORIZED) return false;
  const fetchMs = typeof fetchedAt === "string" ? Date.parse(fetchedAt) : NaN;
  if (!Number.isFinite(fetchMs)) {
    const expMs = typeof expiresAt === "string" ? Date.parse(expiresAt) : NaN;
    return !Number.isFinite(expMs) || expMs <= nowMs;
  }
  const policyCapMs = fetchMs + MANGOOLS_EVIDENCE_TTL_SECONDS * 1000;
  return policyCapMs <= nowMs;
}

function sanitizeKdEnvelopeForRead(
  envelope: CachedIntelligenceEnvelope<MangoolsKdCalculationResult>,
  isStale: boolean,
  nowMs: number,
): {
  data: MangoolsKdCalculationResult;
  envelope: CachedIntelligenceEnvelope<MangoolsKdCalculationResult>;
} {
  const expired =
    isStale ||
    isEnvelopeBeyondEvidenceWindow(
      envelope.fetchedAt ?? envelope.snapshot.updatedAt,
      envelope.expiresAt,
      nowMs,
    );
  const snapshot: MangoolsKdCalculationResult = {
    ...envelope.snapshot,
    fromCache: true,
    stale: isStale,
    competitorMetrics: expired ? [] : envelope.snapshot.competitorMetrics,
  };
  return {
    data: snapshot,
    envelope: {
      ...envelope,
      isStale,
      snapshot,
      metricValues: {
        ...envelope.metricValues,
        competitorsCount: expired
          ? 0
          : (envelope.metricValues?.competitorsCount ??
            envelope.snapshot.competitorMetrics.length),
      },
      creditsConsumed: 0,
      lastReadConsumption: 0,
    },
  };
}

/**
 * Shared durable cache service for Mangools intelligence.
 *
 * Enforces:
 * - Organization + project + account-fingerprint key isolation (zero cross-tenant bleed)
 * - Metric-level source attribution ("mangools") and preserved provider timestamps
 * - Stale-while-displaying retrieval without automatic paid refresh
 * - Cached reads always report 0 new consumption (`creditsConsumed: 0` in response envelope)
 * - Bounded structured SERP evidence retention (`mangools:serp-evidence:v1:*`)
 */
export class MangoolsCacheService {
  static async saveKdResult(
    result: MangoolsKdCalculationResult,
    ttlOrOptions?: number | SaveOptions,
  ): Promise<void> {
    const opts = resolveSaveOptions(ttlOrOptions);
    const ttlSeconds = Math.max(
      MANGOOLS_CACHE_TTL_SECONDS,
      opts.ttlSeconds ?? MANGOOLS_CACHE_TTL_SECONDS,
    );
    const cacheKey = buildMangoolsCacheKey({
      keyword: result.keyword,
      locationCode: result.locationCode,
      languageCode: result.languageCode,
      platform: result.platform,
      organizationId: opts.organizationId,
      projectId: opts.projectId,
      accountFingerprint: opts.accountFingerprint,
    });

    const envelope: CachedIntelligenceEnvelope<MangoolsKdCalculationResult> = {
      provider: "mangools",
      intelligenceType: "kd_serp",
      entityKey: result.keyword.trim().toLowerCase(),
      organizationId: opts.organizationId,
      projectId: opts.projectId,
      accountFingerprint: opts.accountFingerprint,
      locationCode: result.locationCode,
      languageCode: result.languageCode,
      device: result.platform,
      metricValues: {
        kd: result.keywordDifficulty,
        competitorsCount: result.competitorMetrics.length,
      },
      snapshot: { ...result, fromCache: true },
      fetchedAt: new Date().toISOString(),
      providerUpdatedAt: result.updatedAt,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      isStale: false,
      creditsConsumed: opts.actualCreditsSpent ?? 1,
      lastReadConsumption: 0,
    };

    await setCached(cacheKey, envelope, ttlSeconds);
  }

  static async saveSerpEvidenceEnvelope(input: {
    result: MangoolsKdCalculationResult;
    rawResponse: unknown;
    requestTimestamp?: string;
    ttlSeconds?: number;
    organizationId?: string;
    projectId?: string;
    accountFingerprint?: string;
  }): Promise<{
    evidenceReference: string;
    envelope: MangoolsSerpEvidenceEnvelopeV1;
  }> {
    const { result } = input;
    const evidenceReference = buildMangoolsSerpEvidenceKey({
      keyword: result.keyword,
      locationCode: result.locationCode,
      languageCode: result.languageCode,
      platform: result.platform,
      organizationId: input.organizationId,
      projectId: input.projectId,
      accountFingerprint: input.accountFingerprint,
    });
    const ttlSeconds = MANGOOLS_EXTENDED_RETENTION_AUTHORIZED
      ? Math.max(
          MANGOOLS_CACHE_TTL_SECONDS,
          Math.min(
            MANGOOLS_EVIDENCE_TTL_SECONDS,
            input.ttlSeconds ?? MANGOOLS_EVIDENCE_TTL_SECONDS,
          ),
        )
      : // Licensing hardening (Phase 2C Part 1): evidence expires at the
        // Mangools documented 24-hour cache window. Caller TTLs are capped —
        // never extended — while extended retention stays unauthorized.
        Math.max(
          1,
          Math.min(
            MANGOOLS_EVIDENCE_TTL_SECONDS,
            input.ttlSeconds ?? MANGOOLS_EVIDENCE_TTL_SECONDS,
          ),
        );
    const fetchTimestamp = new Date().toISOString();
    const requestTimestamp = input.requestTimestamp ?? fetchTimestamp;
    let countryCode = String(result.locationCode);
    try {
      countryCode = resolveMangoolsMarket(
        result.locationCode,
        result.languageCode,
      ).countryCode;
    } catch {
      // Keep numeric location code if outside configured preset map
    }

    const basePayload: Omit<MangoolsSerpEvidenceEnvelopeV1, "integrityHash"> = {
      schemaVersion: "v1",
      provider: "mangools",
      endpoint: "/kwfinder/serps",
      retentionPolicy: "bounded_structured_evidence",
      ttlSeconds,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      requestedKeyword: result.keyword,
      normalizedKeyword: result.keyword.trim().normalize("NFC").toLowerCase(),
      countryCode,
      locationCode: result.locationCode,
      languageCode: result.languageCode.trim().toLowerCase(),
      platform: result.platform,
      searchEngine: "google",
      requestTimestamp,
      providerMeasuredAt: result.updatedAt ?? null,
      serpCreatedAt: result.serpCreatedAt ?? null,
      fetchTimestamp,
      originalProviderKd: result.keywordDifficulty,
      // Preserve missing/null/unknown-shape provider values: never coerce to
      // `[]` on new writes. Legacy Stage A v1 envelopes legitimately stored `[]`.
      serpFeatures: result.serpFeatures ?? null,
      serpFeaturesImpact: result.serpFeaturesImpact ?? null,
      searchIntent: result.searchIntent ?? null,
      contentTypes: result.contentTypes ?? null,
      kwOpps: result.kwOpps ?? null,
      // Phase 2C: persist per-field metadata lifecycle when the parser recorded it.
      ...(result.serpMetadataStatus !== undefined
        ? { serpMetadataStatus: result.serpMetadataStatus }
        : {}),
      nonOrganicItems: result.nonOrganicItems ?? [],
      normalizedUrlEvidence: result.competitorMetrics.map((metric) => ({
        ...metric,
        url: scrubSecretString(metric.url),
      })),
      sanitizedProviderSummary: buildConservativeProviderSummary(
        input.rawResponse,
        result,
      ),
      organizationId: input.organizationId,
      projectId: input.projectId,
      accountFingerprint: input.accountFingerprint,
    };

    const envelope: MangoolsSerpEvidenceEnvelopeV1 = {
      ...basePayload,
      integrityHash: computeEvidenceIntegrityHash(basePayload),
    };

    await setCached(evidenceReference, envelope, ttlSeconds);
    return { evidenceReference, envelope };
  }

  static async deleteSerpEvidenceEnvelope(
    input: {
      keyword: string;
      locationCode: number;
      languageCode: string;
      platform: MangoolsPlatform;
    } & MangoolsCacheScope,
  ): Promise<void> {
    const key = buildMangoolsSerpEvidenceKey(input);
    if (typeof deleteCached === "function") {
      await deleteCached(key);
    }
  }

  /**
   * Read a bounded SERP evidence envelope with strict expiration enforcement:
   * expired objects (and stale-beyond-TTL leftovers) are physically deleted
   * from R2 on read (`deleteCached`) so expired evidence is NEVER served,
   * not even marked stale, and never lingers in storage.
   */
  static async getSerpEvidenceEnvelope(
    input: {
      keyword: string;
      locationCode: number;
      languageCode: string;
      platform: MangoolsPlatform;
      now?: Date;
    } & MangoolsCacheScope,
  ): Promise<{
    envelope: MangoolsSerpEvidenceEnvelopeV1 | null;
    isStale: boolean;
    expiredAndDeleted: boolean;
    integrityValid: boolean;
    creditsConsumedOnRead: 0;
  }> {
    const key = buildMangoolsSerpEvidenceKey(input);
    const nowMs = (input.now ?? new Date()).getTime();
    const fresh = (await safeGetCached(
      key,
    )) as MangoolsSerpEvidenceEnvelopeV1 | null;

    if (!fresh) {
      // Nothing live: any leftover beyond the R2 TTL window is expired evidence
      // and is physically deleted instead of being surfaced as stale.
      const staleRaw = await safeGetStaleCached(key);
      if (staleRaw) {
        await deleteCached(key);
        return {
          envelope: null,
          isStale: false,
          expiredAndDeleted: true,
          integrityValid: false,
          creditsConsumedOnRead: 0,
        };
      }
      return {
        envelope: null,
        isStale: false,
        expiredAndDeleted: false,
        integrityValid: false,
        creditsConsumedOnRead: 0,
      };
    }

    if (fresh.schemaVersion !== "v1") {
      return {
        envelope: null,
        isStale: false,
        expiredAndDeleted: false,
        integrityValid: false,
        creditsConsumedOnRead: 0,
      };
    }

    const { integrityHash, ...rest } = fresh;
    const expectedHash = computeEvidenceIntegrityHash(rest);
    const effectiveExpiresMs = computeEffectiveEvidenceExpiryMs(fresh);
    if (effectiveExpiresMs === null || effectiveExpiresMs <= nowMs) {
      // Envelope expired under effective retention policy (or carries unusable
      // timestamps): enforce retention on read AND physically remove from R2.
      await deleteCached(key);
      return {
        envelope: null,
        isStale: false,
        expiredAndDeleted: true,
        integrityValid: false,
        creditsConsumedOnRead: 0,
      };
    }

    return {
      envelope: fresh,
      isStale: false,
      expiredAndDeleted: false,
      integrityValid: integrityHash === expectedHash,
      creditsConsumedOnRead: 0,
    };
  }

  /**
   * Persist normalized KD and bounded SERP evidence after a billable lookup
   * without ever triggering duplicate upstream requests on partial cache failure.
   */
  static async saveKdResultWithEvidence(input: {
    normalizedResult: MangoolsKdCalculationResult;
    rawResponse: unknown;
    requestTimestamp?: string;
    cacheTtlSeconds?: number;
    evidenceTtlSeconds?: number;
    actualCreditsSpent?: number;
    organizationId?: string;
    projectId?: string;
    accountFingerprint?: string;
  }): Promise<MangoolsKdCalculationResult> {
    const evidenceKey = buildMangoolsSerpEvidenceKey({
      keyword: input.normalizedResult.keyword,
      locationCode: input.normalizedResult.locationCode,
      languageCode: input.normalizedResult.languageCode,
      platform: input.normalizedResult.platform,
      organizationId: input.organizationId,
      projectId: input.projectId,
      accountFingerprint: input.accountFingerprint,
    });

    let evidenceSaved = false;
    let kdSaved = false;
    const warnings: string[] = [];

    if (input.rawResponse !== undefined && input.rawResponse !== null) {
      try {
        await MangoolsCacheService.saveSerpEvidenceEnvelope({
          result: input.normalizedResult,
          rawResponse: input.rawResponse,
          requestTimestamp: input.requestTimestamp,
          ttlSeconds: input.evidenceTtlSeconds,
          organizationId: input.organizationId,
          projectId: input.projectId,
          accountFingerprint: input.accountFingerprint,
        });
        evidenceSaved = true;
      } catch (err) {
        warnings.push(
          `Evidence envelope persistence failed (${err instanceof Error ? err.message : "unknown error"}); provider lookup not repeated.`,
        );
      }
    }

    const withMeta: MangoolsKdCalculationResult = {
      ...input.normalizedResult,
      evidenceReference: evidenceSaved ? evidenceKey : null,
      evidencePersistenceStatus:
        warnings.length > 0
          ? "partial_failed"
          : evidenceSaved
            ? "stored"
            : "skipped",
      evidencePersistenceWarning: warnings[0] ?? null,
    };

    try {
      await MangoolsCacheService.saveKdResult(withMeta, {
        organizationId: input.organizationId,
        projectId: input.projectId,
        accountFingerprint: input.accountFingerprint,
        ttlSeconds: input.cacheTtlSeconds,
        actualCreditsSpent: input.actualCreditsSpent,
      });
      kdSaved = true;
    } catch (err) {
      warnings.push(
        `Normalized KD cache write failed (${err instanceof Error ? err.message : "unknown error"}); original lookup result preserved in response.`,
      );
    }

    if (!kdSaved && warnings.length > 0) {
      return {
        ...withMeta,
        evidencePersistenceStatus: "partial_failed",
        evidencePersistenceWarning: warnings.join(" "),
      };
    }
    return withMeta;
  }

  static async getKdResult(
    input: {
      keyword: string;
      locationCode: number;
      languageCode: string;
      platform: MangoolsPlatform;
      now?: Date;
    } & MangoolsCacheScope,
  ): Promise<{
    data: MangoolsKdCalculationResult | null;
    isStale: boolean;
    envelope: CachedIntelligenceEnvelope<MangoolsKdCalculationResult> | null;
    creditsConsumedOnRead: 0;
  }> {
    const cacheKey = buildMangoolsCacheKey(input);
    const nowMs = (input.now ?? new Date()).getTime();

    const fresh = (await safeGetCached(cacheKey)) as
      | CachedIntelligenceEnvelope<MangoolsKdCalculationResult>
      | MangoolsKdCalculationResult
      | null;

    if (fresh) {
      await recordCacheHitTelemetry(input);
      if ("intelligenceType" in fresh) {
        const sanitized = sanitizeKdEnvelopeForRead(fresh, false, nowMs);
        return {
          data: sanitized.data,
          isStale: false,
          envelope: sanitized.envelope,
          creditsConsumedOnRead: 0,
        };
      }
      const expired = isEnvelopeBeyondEvidenceWindow(
        fresh.updatedAt,
        null,
        nowMs,
      );
      return {
        data: {
          ...fresh,
          fromCache: true,
          stale: false,
          competitorMetrics: expired ? [] : fresh.competitorMetrics,
        },
        isStale: false,
        envelope: null,
        creditsConsumedOnRead: 0,
      };
    }

    const stale = (await safeGetStaleCached(cacheKey)) as
      | CachedIntelligenceEnvelope<MangoolsKdCalculationResult>
      | MangoolsKdCalculationResult
      | null;

    if (stale) {
      await recordCacheHitTelemetry(input);
      if ("intelligenceType" in stale) {
        const sanitized = sanitizeKdEnvelopeForRead(stale, true, nowMs);
        return {
          data: sanitized.data,
          isStale: true,
          envelope: sanitized.envelope,
          creditsConsumedOnRead: 0,
        };
      }
      return {
        data: {
          ...stale,
          fromCache: true,
          stale: true,
          competitorMetrics: MANGOOLS_EXTENDED_RETENTION_AUTHORIZED
            ? stale.competitorMetrics
            : [],
        },
        isStale: true,
        envelope: null,
        creditsConsumedOnRead: 0,
      };
    }

    return {
      data: null,
      isStale: false,
      envelope: null,
      creditsConsumedOnRead: 0,
    };
  }

  static async saveLinkMinerResult(
    result: LinkMinerOverviewResult,
    ttlOrOptions?: number | SaveOptions,
  ): Promise<void> {
    const opts = resolveSaveOptions(ttlOrOptions);
    const ttlSeconds = Math.max(
      MANGOOLS_CACHE_TTL_SECONDS,
      opts.ttlSeconds ?? MANGOOLS_CACHE_TTL_SECONDS,
    );
    const cacheKey = buildLinkMinerCacheKey({
      target: result.target,
      scope: result.scope,
      organizationId: opts.organizationId,
      projectId: opts.projectId,
      accountFingerprint: opts.accountFingerprint,
    });

    const envelope: CachedIntelligenceEnvelope<LinkMinerOverviewResult> = {
      provider: "mangools",
      intelligenceType: "linkminer",
      entityKey: result.target.toLowerCase(),
      organizationId: opts.organizationId,
      projectId: opts.projectId,
      accountFingerprint: opts.accountFingerprint,
      device: "all",
      metricValues: {
        totalBacklinks: result.totalBacklinks,
        referringDomains: result.referringDomains,
        citationFlow: result.citationFlow,
        trustFlow: result.trustFlow,
      },
      snapshot: { ...result, fromCache: true },
      fetchedAt: result.fetchedAt,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      isStale: false,
      creditsConsumed:
        opts.actualCreditsSpent ??
        result.rawReturnedRows ??
        result.links.length,
      lastReadConsumption: 0,
    };

    await setCached(cacheKey, envelope, ttlSeconds);
  }

  static async getLinkMinerResult(
    input: {
      target: string;
      scope?: "domain" | "url";
      page?: number;
      limit?: number;
      filter?: string;
    } & MangoolsCacheScope,
  ): Promise<{
    data: LinkMinerOverviewResult | null;
    isStale: boolean;
    creditsConsumedOnRead: 0;
  }> {
    const cacheKey = buildLinkMinerCacheKey(input);

    const fresh = (await safeGetCached(cacheKey)) as
      | CachedIntelligenceEnvelope<LinkMinerOverviewResult>
      | LinkMinerOverviewResult
      | null;

    if (fresh) {
      await recordCacheHitTelemetry(input);
      const snap = "snapshot" in fresh ? fresh.snapshot : fresh;
      return {
        data: { ...snap, fromCache: true, stale: false },
        isStale: false,
        creditsConsumedOnRead: 0,
      };
    }

    const stale = (await safeGetStaleCached(cacheKey)) as
      | CachedIntelligenceEnvelope<LinkMinerOverviewResult>
      | LinkMinerOverviewResult
      | null;

    if (stale) {
      await recordCacheHitTelemetry(input);
      const snap = "snapshot" in stale ? stale.snapshot : stale;
      return {
        data: { ...snap, fromCache: true, stale: true },
        isStale: true,
        creditsConsumedOnRead: 0,
      };
    }

    return { data: null, isStale: false, creditsConsumedOnRead: 0 };
  }

  static async saveSiteProfilerResult(
    result: SiteProfilerOverviewResult,
    ttlOrOptions?: number | SaveOptions,
  ): Promise<void> {
    const opts = resolveSaveOptions(ttlOrOptions);
    const ttlSeconds = Math.max(
      MANGOOLS_CACHE_TTL_SECONDS,
      opts.ttlSeconds ?? MANGOOLS_CACHE_TTL_SECONDS,
    );
    const cacheKey = buildSiteProfilerCacheKey({
      domain: result.domain,
      organizationId: opts.organizationId,
      projectId: opts.projectId,
      accountFingerprint: opts.accountFingerprint,
    });

    const envelope: CachedIntelligenceEnvelope<SiteProfilerOverviewResult> = {
      provider: "mangools",
      intelligenceType: "siteprofiler",
      entityKey: result.domain.toLowerCase(),
      organizationId: opts.organizationId,
      projectId: opts.projectId,
      accountFingerprint: opts.accountFingerprint,
      device: "all",
      metricValues: {
        da: result.da,
        pa: result.pa,
        citationFlow: result.citationFlow,
        trustFlow: result.trustFlow,
        alexaRank: result.alexaRank,
        backlinksCount: result.backlinksCount,
        referringDomainsCount: result.referringDomainsCount,
        estimatedMonthlyVisits: result.estimatedMonthlyVisits,
      },
      snapshot: { ...result, fromCache: true },
      fetchedAt: result.fetchedAt,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      isStale: false,
      creditsConsumed: opts.actualCreditsSpent ?? 1,
      lastReadConsumption: 0,
    };

    await setCached(cacheKey, envelope, ttlSeconds);
  }

  static async getSiteProfilerResult(
    input: string | ({ domain: string } & MangoolsCacheScope),
  ): Promise<{
    data: SiteProfilerOverviewResult | null;
    isStale: boolean;
    envelope: CachedIntelligenceEnvelope<SiteProfilerOverviewResult> | null;
    creditsConsumedOnRead: 0;
  }> {
    const cacheKey = buildSiteProfilerCacheKey(input);
    const telemetryScope = typeof input === "string" ? {} : input;

    const fresh = (await safeGetCached(cacheKey)) as
      | CachedIntelligenceEnvelope<SiteProfilerOverviewResult>
      | SiteProfilerOverviewResult
      | null;

    if (fresh) {
      await recordCacheHitTelemetry(telemetryScope);
      if ("intelligenceType" in fresh) {
        return {
          data: { ...fresh.snapshot, fromCache: true, stale: false },
          isStale: false,
          envelope: { ...fresh, creditsConsumed: 0, lastReadConsumption: 0 },
          creditsConsumedOnRead: 0,
        };
      }
      return {
        data: { ...fresh, fromCache: true, stale: false },
        isStale: false,
        envelope: null,
        creditsConsumedOnRead: 0,
      };
    }

    const stale = (await safeGetStaleCached(cacheKey)) as
      | CachedIntelligenceEnvelope<SiteProfilerOverviewResult>
      | SiteProfilerOverviewResult
      | null;

    if (stale) {
      await recordCacheHitTelemetry(telemetryScope);
      if ("intelligenceType" in stale) {
        return {
          data: { ...stale.snapshot, fromCache: true, stale: true },
          isStale: true,
          envelope: {
            ...stale,
            isStale: true,
            creditsConsumed: 0,
            lastReadConsumption: 0,
          },
          creditsConsumedOnRead: 0,
        };
      }
      return {
        data: { ...stale, fromCache: true, stale: true },
        isStale: true,
        envelope: null,
        creditsConsumedOnRead: 0,
      };
    }

    return {
      data: null,
      isStale: false,
      envelope: null,
      creditsConsumedOnRead: 0,
    };
  }

  static async saveSiteProfilerSupplementResult(
    input: MangoolsSiteProfilerSupplementSnapshot & SaveOptions,
  ): Promise<void> {
    const ttlSeconds = Math.max(
      MANGOOLS_CACHE_TTL_SECONDS,
      input.ttlSeconds ?? MANGOOLS_CACHE_TTL_SECONDS,
    );
    const cacheKey = buildSiteProfilerSupplementCacheKey({
      domain: input.domain,
      supplement: input.supplement,
      organizationId: input.organizationId,
      projectId: input.projectId,
      accountFingerprint: input.accountFingerprint,
    });

    const envelope: CachedIntelligenceEnvelope<MangoolsSiteProfilerSupplementSnapshot> =
      {
        provider: "mangools",
        intelligenceType: "siteprofiler_supplement",
        entityKey: `${input.supplement}:${input.domain.toLowerCase()}`,
        organizationId: input.organizationId,
        projectId: input.projectId,
        accountFingerprint: input.accountFingerprint,
        device: "all",
        metricValues: {},
        snapshot: {
          supplement: input.supplement,
          domain: input.domain.toLowerCase(),
          payload: input.payload,
          fetchedAt: input.fetchedAt,
        },
        fetchedAt: input.fetchedAt,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
        isStale: false,
        creditsConsumed: 0,
        lastReadConsumption: 0,
      };

    await setCached(cacheKey, envelope, ttlSeconds);
  }

  static async getSiteProfilerSupplementResult(
    input: {
      domain: string;
      supplement: SiteProfilerSupplementKey;
    } & MangoolsCacheScope,
  ): Promise<{
    data: MangoolsSiteProfilerSupplementSnapshot | null;
    isStale: boolean;
    creditsConsumedOnRead: 0;
  }> {
    const cacheKey = buildSiteProfilerSupplementCacheKey(input);

    const fresh = (await safeGetCached(cacheKey)) as
      | CachedIntelligenceEnvelope<MangoolsSiteProfilerSupplementSnapshot>
      | MangoolsSiteProfilerSupplementSnapshot
      | null;

    if (fresh) {
      const snap = "snapshot" in fresh ? fresh.snapshot : fresh;
      if (snap && !snap.payload) {
        // Unusable supplement payloads are never re-serveable from cache.
        return { data: null, isStale: false, creditsConsumedOnRead: 0 };
      }
      await recordCacheHitTelemetry(input);
      return { data: snap, isStale: false, creditsConsumedOnRead: 0 };
    }

    // Stale supplement snapshots are intentionally NOT reused: prerequisites
    // for free supplements require a qualifying fresh overview anyway.
    return { data: null, isStale: false, creditsConsumedOnRead: 0 };
  }

  static async saveCompetitorKeywordsResult(
    result: MangoolsCompetitorKeywordsResult,
    ttlOrOptions?: number | SaveOptions,
  ): Promise<void> {
    const opts = resolveSaveOptions(ttlOrOptions);
    const ttlSeconds = Math.max(
      MANGOOLS_CACHE_TTL_SECONDS,
      opts.ttlSeconds ?? MANGOOLS_CACHE_TTL_SECONDS,
    );
    const cacheKey = buildCompetitorKeywordsCacheKey({
      domain: result.domain,
      locationCode: result.locationCode,
      languageCode: result.languageCode,
      organizationId: opts.organizationId,
      projectId: opts.projectId,
      accountFingerprint: opts.accountFingerprint,
    });

    const envelope: CachedIntelligenceEnvelope<MangoolsCompetitorKeywordsResult> =
      {
        provider: "mangools",
        intelligenceType: "competitor_keywords",
        entityKey: result.domain.toLowerCase(),
        organizationId: opts.organizationId,
        projectId: opts.projectId,
        accountFingerprint: opts.accountFingerprint,
        locationCode: result.locationCode,
        languageCode: result.languageCode,
        device: "all",
        metricValues: {
          keywordCount: result.keywords.length,
        },
        snapshot: { ...result, fromCache: true },
        fetchedAt: result.fetchedAt,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
        isStale: false,
        creditsConsumed: opts.actualCreditsSpent ?? 1,
        lastReadConsumption: 0,
      };

    await setCached(cacheKey, envelope, ttlSeconds);
  }

  static async getCompetitorKeywordsResult(
    input: {
      domain: string;
      locationCode: number;
      languageCode: string;
    } & MangoolsCacheScope,
  ): Promise<{
    data: MangoolsCompetitorKeywordsResult | null;
    isStale: boolean;
    creditsConsumedOnRead: 0;
  }> {
    const cacheKey = buildCompetitorKeywordsCacheKey(input);

    const fresh = (await safeGetCached(cacheKey)) as
      | CachedIntelligenceEnvelope<MangoolsCompetitorKeywordsResult>
      | MangoolsCompetitorKeywordsResult
      | null;

    if (fresh) {
      await recordCacheHitTelemetry(input);
      const snap = "snapshot" in fresh ? fresh.snapshot : fresh;
      return {
        data: { ...snap, fromCache: true, stale: false },
        isStale: false,
        creditsConsumedOnRead: 0,
      };
    }

    const stale = (await safeGetStaleCached(cacheKey)) as
      | CachedIntelligenceEnvelope<MangoolsCompetitorKeywordsResult>
      | MangoolsCompetitorKeywordsResult
      | null;

    if (stale) {
      await recordCacheHitTelemetry(input);
      const snap = "snapshot" in stale ? stale.snapshot : stale;
      return {
        data: { ...snap, fromCache: true, stale: true },
        isStale: true,
        creditsConsumedOnRead: 0,
      };
    }

    return { data: null, isStale: false, creditsConsumedOnRead: 0 };
  }

  static async saveKeywordGapResult(
    result: MangoolsKeywordGapResult,
    ttlOrOptions?: number | SaveOptions,
  ): Promise<void> {
    const opts = resolveSaveOptions(ttlOrOptions);
    const ttlSeconds = Math.max(
      MANGOOLS_CACHE_TTL_SECONDS,
      opts.ttlSeconds ?? MANGOOLS_CACHE_TTL_SECONDS,
    );
    const cacheKey = buildKeywordGapCacheKey({
      targetDomain: result.targetDomain,
      competitorDomains: result.competitorDomains,
      locationCode: result.locationCode,
      languageCode: result.languageCode,
      organizationId: opts.organizationId,
      projectId: opts.projectId,
      accountFingerprint: opts.accountFingerprint,
    });

    const envelope: CachedIntelligenceEnvelope<MangoolsKeywordGapResult> = {
      provider: "mangools",
      intelligenceType: "keyword_gap",
      entityKey: result.targetDomain.toLowerCase(),
      organizationId: opts.organizationId,
      projectId: opts.projectId,
      accountFingerprint: opts.accountFingerprint,
      locationCode: result.locationCode,
      languageCode: result.languageCode,
      device: "all",
      metricValues: {
        opportunityCount: result.keywords.filter(
          (k) => k.targetPosition === null,
        ).length,
        totalKeywords: result.keywords.length,
      },
      snapshot: { ...result, fromCache: true },
      fetchedAt: result.fetchedAt,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      isStale: false,
      creditsConsumed:
        opts.actualCreditsSpent ?? result.competitorDomains.length,
      lastReadConsumption: 0,
    };

    await setCached(cacheKey, envelope, ttlSeconds);
  }

  static async getKeywordGapResult(
    input: {
      targetDomain: string;
      competitorDomains: string[];
      locationCode: number;
      languageCode: string;
    } & MangoolsCacheScope,
  ): Promise<{
    data: MangoolsKeywordGapResult | null;
    isStale: boolean;
    creditsConsumedOnRead: 0;
  }> {
    const cacheKey = buildKeywordGapCacheKey(input);

    const fresh = (await safeGetCached(cacheKey)) as
      | CachedIntelligenceEnvelope<MangoolsKeywordGapResult>
      | MangoolsKeywordGapResult
      | null;

    if (fresh) {
      await recordCacheHitTelemetry(input);
      const snap = "snapshot" in fresh ? fresh.snapshot : fresh;
      return {
        data: { ...snap, fromCache: true, stale: false },
        isStale: false,
        creditsConsumedOnRead: 0,
      };
    }

    const stale = (await safeGetStaleCached(cacheKey)) as
      | CachedIntelligenceEnvelope<MangoolsKeywordGapResult>
      | MangoolsKeywordGapResult
      | null;

    if (stale) {
      await recordCacheHitTelemetry(input);
      const snap = "snapshot" in stale ? stale.snapshot : stale;
      return {
        data: { ...snap, fromCache: true, stale: true },
        isStale: true,
        creditsConsumedOnRead: 0,
      };
    }

    return { data: null, isStale: false, creditsConsumedOnRead: 0 };
  }
}
