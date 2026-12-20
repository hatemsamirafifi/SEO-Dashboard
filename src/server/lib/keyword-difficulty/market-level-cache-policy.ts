/**
 * Market-Level KD Cache Policy.
 *
 * Governed cache layer for general market-level organic keyword difficulty:
 * provider-sharing capability gates (strictest contributing provider wins),
 * canonical evidence identity strictly isolated from tenant/credential
 * identity, governed per-scope storage keys, and tamper-evident cache
 * envelopes. Global cross-tenant sharing requires EVERY contributing provider
 * to allow it AND have written licensing confirmation on file. Engine C stays
 * `inactive_blocked`; personalized KD is never cached here.
 */
import { z } from "zod";
import { createHash } from "node:crypto";
import {
  buildCanonicalMarketKdCacheKey,
  canonicalMarketKdInputSchema,
} from "./market-level-kd-contract";
import {
  nativeKdRetainedRecordSchema,
  type NativeKdRetainedRecord,
} from "./native-kd-governance";

export const MARKET_KD_CACHE_VERSION = "market_kd_cache_v2" as const;
export const MARKET_KD_EVIDENCE_SCHEMA_VERSION =
  "market_kd_evidence_v2" as const;

export type MarketKdStorageScope =
  | "project_scoped"
  | "tenant_scoped"
  | "global_shared"
  | "prohibited";

export type MarketKdCredentialSource =
  | "organization"
  | "project"
  | "env"
  | "unconfigured";

const EVIDENCE_SCHEMA_V = MARKET_KD_EVIDENCE_SCHEMA_VERSION;

/** Fixed provider licensing determinations (no implied permission invented). */
const STATUS = {
  serper: "blocked_unresolved_contractual_rights",
  publicHtml: "public_derived_counts_only",
  openPageRank: "prohibited_in_market_level_path",
  dataforseo: "paid_fallback_requires_explicit_budget_auth",
  seranking: "blocked_pending_written_confirmation",
  mangools: "prohibited_for_engine_c",
  googleAds: "paid_ads_competition_not_organic_kd",
  synthetic: "synthetic_test_fixture_only",
} as const;

function cap(
  status: string,
  scope: MarketKdStorageScope,
  tenantReuse: boolean,
  paidAuth: boolean,
) {
  return {
    crossTenantGlobalSharingAllowed: false,
    writtenLicensingConfirmationReceived: false,
    sameTenantSharedCredentialReuseAllowed: tenantReuse,
    maxStorageScope: scope,
    paidFallbackRequiresExplicitBudgetAuth: paidAuth,
    licensingStatus: status,
  };
}

export type MarketKdProviderSharingCapability = ReturnType<typeof cap>;

/**
 * No provider currently allows cross-tenant global sharing or has written
 * licensing confirmation on file, so `global_shared` stays unreachable until
 * one explicitly opts in with written confirmation.
 */
export const MARKET_KD_PROVIDER_SHARING_CAPABILITIES: Record<
  string,
  MarketKdProviderSharingCapability
> = {
  serper: cap(STATUS.serper, "tenant_scoped", true, false),
  public_html_structure: cap(STATUS.publicHtml, "tenant_scoped", true, false),
  open_page_rank: cap(STATUS.openPageRank, "prohibited", false, false),
  dataforseo: cap(STATUS.dataforseo, "project_scoped", false, true),
  seranking: cap(STATUS.seranking, "prohibited", false, true),
  mangools: cap(STATUS.mangools, "prohibited", false, true),
  google_ads: cap(STATUS.googleAds, "prohibited", false, false),
  synthetic_fixture: cap(STATUS.synthetic, "project_scoped", false, false),
};

export type MarketKdProviderSharingGateResult = {
  cacheAllowed: boolean;
  effectiveScope: MarketKdStorageScope;
  maxAllowedScope: MarketKdStorageScope;
  globalSharingPermitted: boolean;
  globalSharingBlockedReason: string | null;
};

const RANK: Record<MarketKdStorageScope, number> = {
  prohibited: 0,
  project_scoped: 1,
  tenant_scoped: 2,
  global_shared: 3,
};

function gateFailClosed(reason: string): MarketKdProviderSharingGateResult {
  return {
    cacheAllowed: false,
    effectiveScope: "prohibited",
    maxAllowedScope: "prohibited",
    globalSharingPermitted: false,
    globalSharingBlockedReason: reason,
  };
}

/**
 * Strictest-provider gate: empty/unknown/prohibited providers fail closed;
 * project credentials cap at `project_scoped`; `global_shared` requires
 * written confirmation from every contributing provider, else fails closed
 * (or explicitly downgrades when `allowFallbackToTenantScope` is set).
 */
export function resolveMarketKdProviderSharingGate(input: {
  providers: readonly string[];
  credentialSource?: MarketKdCredentialSource;
  requestedScope?: MarketKdStorageScope;
  allowFallbackToTenantScope?: boolean;
}): MarketKdProviderSharingGateResult {
  const credentialSource = input.credentialSource ?? "organization";
  if (input.providers.length === 0)
    return gateFailClosed("No contributing providers declared.");
  let maxAllowedScope: MarketKdStorageScope = "global_shared";
  let globalAllowed = true;
  const blockedLicensors: string[] = [];
  for (const provider of input.providers) {
    const capability = MARKET_KD_PROVIDER_SHARING_CAPABILITIES[provider];
    if (!capability)
      return gateFailClosed(
        `Unknown provider "${provider}" has no sharing capability.`,
      );
    const {
      maxStorageScope,
      licensingStatus,
      crossTenantGlobalSharingAllowed: crossOk,
      writtenLicensingConfirmationReceived: writtenOk,
    } = capability;
    if (RANK[maxStorageScope] < RANK[maxAllowedScope]) {
      maxAllowedScope = maxStorageScope;
    }
    if (!crossOk || !writtenOk) {
      globalAllowed = false;
      blockedLicensors.push(`${provider} (${licensingStatus})`);
    }
  }
  if (
    credentialSource === "project" &&
    RANK[maxAllowedScope] > RANK["project_scoped"]
  ) {
    maxAllowedScope = "project_scoped";
  }
  const globalSharingPermitted =
    globalAllowed && maxAllowedScope === "global_shared";
  const globalSharingBlockedReason = globalSharingPermitted
    ? null
    : `Global sharing blocked: ${blockedLicensors.join("; ") || "credential scope cap"}.`;
  const requestedScope =
    input.requestedScope ??
    (credentialSource === "project" ? "project_scoped" : "tenant_scoped");
  if (requestedScope === "global_shared" && !globalSharingPermitted) {
    if (
      input.allowFallbackToTenantScope === true &&
      RANK[maxAllowedScope] > 0
    ) {
      const fallback =
        credentialSource === "project" ? "project_scoped" : "tenant_scoped";
      const effectiveScope =
        RANK[fallback] <= RANK[maxAllowedScope] ? fallback : maxAllowedScope;
      return {
        cacheAllowed: true,
        effectiveScope,
        maxAllowedScope,
        globalSharingPermitted: false,
        globalSharingBlockedReason,
      };
    }
    return gateFailClosed(
      globalSharingBlockedReason ?? "Global sharing not permitted.",
    );
  }
  const effectiveScope =
    RANK[requestedScope] <= RANK[maxAllowedScope]
      ? requestedScope
      : maxAllowedScope;
  return {
    cacheAllowed: effectiveScope !== "prohibited",
    effectiveScope,
    maxAllowedScope,
    globalSharingPermitted,
    globalSharingBlockedReason,
  };
}

/**
 * Tenant, personalization, authority, and credential fields are structurally
 * rejected from the canonical market evidence identity: the strict schema
 * rejects every unknown key, and the explicit set below fails fast with a
 * clear error.
 */
const forbiddenIdentityFieldSet = new Set(
  "userId projectId organizationId targetDomain domainOwnership gscProperty privateRankingHistory apiKey oprScore oprAsOf oprDerivedUseAuthorized".split(
    " ",
  ),
);

/**
 * Canonical market evidence identity schema — extends the strict canonical
 * market-level KD input (keyword normalized via `normalizeMarketKdKeyword` in
 * the contract builder) with cache-policy identity dimensions: provider
 * compatibility, evidence schema version, freshness policy, snapshot identity.
 */
export const canonicalMarketEvidenceIdentitySchema =
  canonicalMarketKdInputSchema.extend({
    providerCompatibilityId: z.string().trim().min(1),
    evidenceSchemaVersion: z
      .literal(EVIDENCE_SCHEMA_V)
      .default(EVIDENCE_SCHEMA_V),
    freshnessPolicyId: z.string().trim().min(1),
    snapshotIdentity: z.string().trim().min(1).default("live_window"),
  });

export type MarketKdEvidenceIdentity = {
  normalizedKeyword: string;
  canonicalMarketCacheKey: string;
  evidenceIdentityKey: string;
  evidenceHashSha256: string;
  canonicalEvidenceScope: Record<string, string | null>;
};

/**
 * Build the canonical market evidence identity for one keyword request.
 * Purely deterministic: identical market evidence yields identical identity
 * keys/hashes; every dimension (keyword, country, location, language, engine,
 * device, SERP timestamp, model, provider compatibility, freshness policy,
 * snapshot) participates in the hash.
 */
export function buildCanonicalMarketKdEvidenceIdentity(
  rawInput: unknown,
): MarketKdEvidenceIdentity {
  if (typeof rawInput === "object" && rawInput !== null) {
    const forbidden = Object.keys(rawInput).filter((key) =>
      forbiddenIdentityFieldSet.has(key),
    );
    if (forbidden.length > 0)
      throw new Error(
        `Market KD evidence identity rejects forbidden fields: ${forbidden.join(", ")}.`,
      );
  }
  const parsed = canonicalMarketEvidenceIdentitySchema.parse(rawInput);
  const {
    providerCompatibilityId,
    evidenceSchemaVersion,
    freshnessPolicyId,
    snapshotIdentity,
    ...canonicalInput
  } = parsed;
  const canonical = buildCanonicalMarketKdCacheKey(canonicalInput);
  const canonicalEvidenceScope: Record<string, string | null> = {
    ...canonical.canonicalScope,
    serpEvidenceTimestamp: parsed.serpEvidenceTimestamp ?? null,
    providerCompatibilityId,
    evidenceSchemaVersion,
    freshnessPolicyId,
    snapshotIdentity,
  };
  const evidenceIdentityKey = JSON.stringify(canonicalEvidenceScope);
  return {
    normalizedKeyword: canonical.normalizedKeyword,
    canonicalMarketCacheKey: canonical.cacheKey,
    evidenceIdentityKey,
    evidenceHashSha256: createHash("sha256")
      .update(evidenceIdentityKey)
      .digest("hex"),
    canonicalEvidenceScope,
  };
}

export type MarketKdAuthorizationIdentity = {
  organizationId: string;
  projectId: string;
  credentialAccountHash: string;
};

type GovernedKeyInput = {
  evidenceIdentity: MarketKdEvidenceIdentity;
  authorization?: Partial<MarketKdAuthorizationIdentity>;
  storageScope: MarketKdStorageScope;
};

/**
 * Evidence identity is fully separated from authorization/credential identity:
 * the evidence hash carries only market dimensions; org/project/credential
 * identifiers live exclusively in the key segments below.
 */
export function buildGovernedMarketCacheStorageKey(
  input: GovernedKeyInput,
): string {
  if (input.storageScope === "prohibited") {
    throw new Error("Market KD storage is prohibited for this evidence.");
  }
  if (input.storageScope === "global_shared") {
    return `market-kd:v2:global:ev=${input.evidenceIdentity.evidenceHashSha256.slice(0, 32)}`;
  }
  const { organizationId, projectId, credentialAccountHash } =
    input.authorization ?? {};
  if (!organizationId || !credentialAccountHash) {
    throw new Error("Missing organizationId/credentialAccountHash.");
  }
  if (input.storageScope === "project_scoped") {
    if (!projectId) throw new Error("project_scoped keys require projectId.");
    return `market-kd:v2:proj:org=${organizationId}:proj=${projectId}:cred=${credentialAccountHash.slice(0, 16)}:ev=${input.evidenceIdentity.evidenceHashSha256.slice(0, 32)}`;
  }
  return `market-kd:v2:tenant:org=${organizationId}:cred=${credentialAccountHash.slice(0, 16)}:ev=${input.evidenceIdentity.evidenceHashSha256.slice(0, 32)}`;
}

/**
 * Single-flight dedup key: two projects in the SAME org sharing an org
 * credential deduplicate under `tenant_scoped`; project-scoped API keys and
 * separate orgs never collide or leak.
 */
export function buildSingleFlightMarketKey(input: GovernedKeyInput): string {
  if (input.storageScope === "global_shared") {
    return `market-kd:v2:flight:global:ev=${input.evidenceIdentity.evidenceHashSha256.slice(0, 32)}`;
  }
  return `market-kd:v2:flight:${buildGovernedMarketCacheStorageKey(input)}`;
}

export const marketKdCacheEnvelopeSchema = z.strictObject({
  cacheVersion: z.literal(MARKET_KD_CACHE_VERSION),
  evidenceSchemaVersion: z.literal(MARKET_KD_EVIDENCE_SCHEMA_VERSION),
  evidenceIdentityKey: z.string().min(1),
  evidenceHashSha256: z.string().min(1),
  storageScope: z.enum(["project_scoped", "tenant_scoped", "global_shared"]),
  providers: z.array(z.string().min(1)),
  credentialAccountHash: z.string().min(1).nullable(),
  containsPrivateTenantData: z.literal(false),
  provenanceDigestSha256: z.string().min(1),
  createdAt: z.string().min(1),
  expiresAt: z.string().min(1),
  revokedAt: z.string().min(1).nullable(),
  record: nativeKdRetainedRecordSchema,
});

export type MarketKdCacheEnvelope = z.infer<typeof marketKdCacheEnvelopeSchema>;

/**
 * Deterministic provenance digest over the immutable evidence identity, the
 * contributing provider list, and the record's score/coverage/competitor
 * domains/modelVersion/engineCState — any tampering breaks it.
 */
export function computeMarketProvenanceDigestSha256(input: {
  evidenceIdentityKey: string;
  evidenceHashSha256: string;
  providers: readonly string[];
  record: NativeKdRetainedRecord;
}): string {
  const r = input.record;
  const payload = [
    `${JSON.stringify([input.evidenceIdentityKey, input.evidenceHashSha256])}|${JSON.stringify([...input.providers].toSorted())}`,
    // prettier-ignore
    JSON.stringify([r.keyword, r.normalizedScopeKey, r.organizationId, r.projectId, r.countryCode, r.locationCode, r.languageCode, r.declaredIntent, r.deviceProvenance, r.modelVersion]),
    // prettier-ignore
    JSON.stringify([r.experimentalScore, r.abstained, r.abstentionReason, r.evidenceConfidence01, r.evidenceCompleteness01, r.organicResultCount, r.pageStructureParsedCount]),
    JSON.stringify([r.isValidatedKd, r.validationStatus, r.engineCState]),
    JSON.stringify(r.competitorBreakdown.map((row) => [row.rank, row.domain])),
  ].join("|");
  return createHash("sha256").update(payload).digest("hex");
}

export function createMarketKdCacheEnvelope(input: {
  evidenceIdentity: MarketKdEvidenceIdentity;
  authorization: MarketKdAuthorizationIdentity;
  storageScope: MarketKdStorageScope;
  providers: readonly string[];
  record: NativeKdRetainedRecord;
  now?: Date;
}): MarketKdCacheEnvelope {
  if (input.storageScope === "prohibited")
    throw new Error('Cannot create a Market KD cache envelope: "prohibited".');
  const record = nativeKdRetainedRecordSchema.parse(input.record);
  const identity = input.evidenceIdentity;
  const credentialAccountHash =
    input.storageScope === "global_shared"
      ? null
      : input.authorization.credentialAccountHash;
  return {
    cacheVersion: MARKET_KD_CACHE_VERSION,
    evidenceSchemaVersion: MARKET_KD_EVIDENCE_SCHEMA_VERSION,
    evidenceIdentityKey: identity.evidenceIdentityKey,
    evidenceHashSha256: identity.evidenceHashSha256,
    storageScope: input.storageScope,
    providers: [...input.providers],
    credentialAccountHash,
    containsPrivateTenantData: false,
    provenanceDigestSha256: computeMarketProvenanceDigestSha256({
      ...identity,
      providers: input.providers,
      record,
    }),
    createdAt: (input.now ?? new Date()).toISOString(),
    expiresAt: record.expiresAt,
    revokedAt: null,
    record,
  };
}

export type MarketKdCacheEnvelopeValidation =
  | { ok: true; envelope: MarketKdCacheEnvelope }
  | { ok: false; rejectionReason: string };

function reject(reason: string): MarketKdCacheEnvelopeValidation {
  return { ok: false, rejectionReason: reason };
}

export type MarketKdCacheEnvelopeExpectation = {
  evidenceIdentity: MarketKdEvidenceIdentity;
  authorization?: MarketKdAuthorizationIdentity;
  providers?: readonly string[];
  credentialSource?: MarketKdCredentialSource;
  allowGlobalShared?: boolean;
  now?: Date;
};

/**
 * Validate a stored envelope: schema integrity, recomputed provenance digest
 * (cache-poisoning detection), evidence identity match, provider-sharing gate
 * (rejecting unpermitted `global_shared`), tenant org/project and credential
 * authorization, revocation, freshness, and Engine C invariants.
 */
export function validateMarketKdCacheEnvelope(
  raw: unknown,
  expected: MarketKdCacheEnvelopeExpectation,
): MarketKdCacheEnvelopeValidation {
  const parsed = marketKdCacheEnvelopeSchema.safeParse(raw);
  if (!parsed.success) return reject("Envelope failed schema validation.");
  const envelope = parsed.data;
  const { evidenceIdentity, authorization, providers, credentialSource } =
    expected;
  const digest = computeMarketProvenanceDigestSha256(envelope);
  if (digest !== envelope.provenanceDigestSha256) {
    return reject("Provenance digest mismatch (cache poisoning detected).");
  }
  if (
    envelope.evidenceIdentityKey !== evidenceIdentity.evidenceIdentityKey ||
    envelope.evidenceHashSha256 !== evidenceIdentity.evidenceHashSha256
  ) {
    return reject("Evidence identity mismatch.");
  }
  const gate = resolveMarketKdProviderSharingGate({
    providers: providers ?? envelope.providers,
    credentialSource,
    requestedScope: envelope.storageScope,
  });
  if (!gate.cacheAllowed || gate.effectiveScope !== envelope.storageScope)
    return reject(
      `Provider-sharing gate rejected scope "${envelope.storageScope}".`,
    );
  if (
    envelope.storageScope === "global_shared" &&
    (expected.allowGlobalShared !== true || !gate.globalSharingPermitted)
  ) {
    return reject("Global cross-tenant cache sharing is not permitted.");
  }
  if (envelope.storageScope !== "global_shared") {
    const tenantOk =
      envelope.record.organizationId === authorization?.organizationId &&
      envelope.credentialAccountHash === authorization?.credentialAccountHash &&
      (envelope.storageScope !== "project_scoped" ||
        envelope.record.projectId === authorization?.projectId);
    if (!tenantOk) return reject("Tenant/credential authorization mismatch.");
  }
  if (envelope.revokedAt !== null) return reject("Envelope has been revoked.");
  if (Date.parse(envelope.expiresAt) <= (expected.now ?? new Date()).getTime())
    return reject("Envelope has expired.");
  const engineC = envelope.record.engineCState;
  if (engineC.status !== "inactive_blocked" || engineC.numericKd !== null)
    return reject("Engine C state invariant violated.");
  return { ok: true, envelope };
}
