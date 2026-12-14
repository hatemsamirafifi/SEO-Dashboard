/**
 * Canonical SE Ranking billing account identity resolution (Phase 4F).
 *
 * Strictly separates:
 * - `credentialFingerprint`: the SHA-256 hash of a single API key, used for
 *   key-specific audit trails and D1 credential bindings.
 * - `billingAccountKey`: the canonical shared subscription/billing identity
 *   used to key spend caps, unresolved exposure, and protective blocks so
 *   rotating keys or using multiple API keys under the same SE Ranking
 *   subscription cannot reset spend or bypass a protective block.
 *
 * Fail-closed contract:
 * - Missing, empty, truncated (`fpPrefix:...`), `"unverified"`, `"default"`, or
 *   `"__unscoped__"` billing identities NEVER fail-open on billable paths.
 * - Unrelated billing accounts remain strictly isolated.
 */
import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import { SeRankingCreditExhaustedError } from "./errors";

export type SeRankingBillingIdentitySource =
  | "explicit_billing_account_key"
  | "configured_shared_subscription_map"
  | "single_credential";

export type SeRankingBillingAccountIdentity = {
  /** Canonical durable ledger & protective-block key. */
  billingAccountKey: string;
  /** Presenting credential fingerprint (nullable only if caller supplied billingAccountKey alone). */
  credentialFingerprint: string | null;
  source: SeRankingBillingIdentitySource;
};

const inMemoryCredentialAliasMap = new Map<string, string>();

const UNVERIFIED_IDENTITY_TOKENS = new Set([
  "__unscoped__",
  "unscoped",
  "unverified",
  "unknown",
  "default",
  "none",
  "null",
  "undefined",
]);

function normalizeToken(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const SHA256_64_HEX_REGEX = /^[0-9a-f]{64}$/i;

/**
 * Deterministic legacy 32-char prefix emitted prior to Phase 5C by truncated
 * SHA-256 callers. Returned strictly for canonical 64-char SHA-256 digests so
 * two distinct keys are never conflated.
 */
export function legacyTruncatedSha256Key(
  value: string | null | undefined,
): string | null {
  const token = normalizeToken(value);
  if (!token || !SHA256_64_HEX_REGEX.test(token)) return null;
  return token.toLowerCase().slice(0, 32);
}

export function isUnverifiedBillingIdentityToken(
  value: string | null | undefined,
): boolean {
  const token = normalizeToken(value);
  if (!token) return true;
  if (UNVERIFIED_IDENTITY_TOKENS.has(token.toLowerCase())) return true;
  if (token.startsWith("fpPrefix:")) return true;
  return false;
}

/**
 * Register a shared-subscription mapping between one or more API key
 * fingerprints and a single canonical `billingAccountKey` (primarily for tests
 * and in-process configuration).
 */
export function registerSeRankingBillingAccountAliases(
  billingAccountKey: string,
  credentialFingerprints: readonly string[],
): void {
  if (isUnverifiedBillingIdentityToken(billingAccountKey)) {
    throw new SeRankingCreditExhaustedError(
      `Cannot register an unverified billingAccountKey '${String(billingAccountKey)}'.`,
    );
  }
  const canonical = billingAccountKey.trim();
  for (const fp of credentialFingerprints) {
    if (isUnverifiedBillingIdentityToken(fp)) continue;
    const normalizedFp = fp.trim();
    const existing = inMemoryCredentialAliasMap.get(normalizedFp);
    if (existing && existing !== canonical) {
      throw new SeRankingCreditExhaustedError(
        `Conflicting SE Ranking billing account alias for credential '${normalizedFp}': already mapped to '${existing}', cannot rebind to '${canonical}'.`,
      );
    }
    inMemoryCredentialAliasMap.set(normalizedFp, canonical);
  }
}

export function resetSeRankingBillingAccountAliases(): void {
  inMemoryCredentialAliasMap.clear();
}

export function getRegisteredCredentialsForBillingAccountSync(
  billingAccountKey: string,
): string[] {
  const result: string[] = [];
  for (const [
    credential,
    mappedAccount,
  ] of inMemoryCredentialAliasMap.entries()) {
    if (mappedAccount === billingAccountKey) result.push(credential);
  }
  return result;
}

function parseConfiguredAliasJson(raw: string): Map<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (err) {
    throw new SeRankingCreditExhaustedError(
      `Invalid SERANKING_BILLING_ACCOUNT_ALIASES JSON (failing closed): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SeRankingCreditExhaustedError(
      "SERANKING_BILLING_ACCOUNT_ALIASES must be a JSON object mapping billing keys to credential fingerprints.",
    );
  }
  const map = new Map<string, string>();
  for (const [key, val] of Object.entries(parsed)) {
    if (Array.isArray(val)) {
      if (isUnverifiedBillingIdentityToken(key)) continue;
      for (const item of val) {
        if (
          typeof item === "string" &&
          !isUnverifiedBillingIdentityToken(item)
        ) {
          map.set(item.trim(), key.trim());
        }
      }
      continue;
    }
    if (
      typeof val === "string" &&
      !isUnverifiedBillingIdentityToken(key) &&
      !isUnverifiedBillingIdentityToken(val)
    ) {
      map.set(key.trim(), val.trim());
    }
  }
  return map;
}

export async function lookupConfiguredBillingAccountAlias(
  credentialFingerprint: string | null,
): Promise<string | null> {
  if (!credentialFingerprint) return null;
  const fromMemory = inMemoryCredentialAliasMap.get(credentialFingerprint);
  if (fromMemory) return fromMemory;
  const envJson = await getOptionalEnvValue(
    "SERANKING_BILLING_ACCOUNT_ALIASES",
  );
  if (!envJson) return null;
  const envMap = parseConfiguredAliasJson(envJson);
  return envMap.get(credentialFingerprint) ?? null;
}

export function lookupBillingAccountAliasSync(
  credentialFingerprint: string | null,
): string | null {
  if (!credentialFingerprint) return null;
  return inMemoryCredentialAliasMap.get(credentialFingerprint) ?? null;
}

/**
 * Resolve canonical `billingAccountKey` cleanly from optional explicit
 * billing key + credential fingerprint. Throws fail-closed on missing or
 * unverified identity, and on alias conflicts.
 */
export async function resolveSeRankingBillingAccountIdentity(input: {
  billingAccountKey?: string | null;
  accountKey?: string | null;
  credentialFingerprint?: string | null;
}): Promise<SeRankingBillingAccountIdentity> {
  const credentialFingerprint = normalizeToken(
    input.credentialFingerprint ?? input.accountKey,
  );
  const explicitBilling = normalizeToken(input.billingAccountKey);

  if (
    credentialFingerprint !== null &&
    isUnverifiedBillingIdentityToken(credentialFingerprint)
  ) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking credential identity '${credentialFingerprint}' is unverified; failing closed instead of authorizing billable requests.`,
    );
  }
  if (
    explicitBilling !== null &&
    isUnverifiedBillingIdentityToken(explicitBilling)
  ) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking billingAccountKey '${explicitBilling}' is unverified; failing closed instead of authorizing billable requests.`,
    );
  }

  const aliased = await lookupConfiguredBillingAccountAlias(
    credentialFingerprint,
  );
  if (explicitBilling !== null) {
    if (aliased !== null && aliased !== explicitBilling) {
      throw new SeRankingCreditExhaustedError(
        `SE Ranking billing identity conflict: credential maps to '${aliased}' but caller specified '${explicitBilling}'; failing closed.`,
      );
    }
    return {
      billingAccountKey: explicitBilling,
      credentialFingerprint,
      source: "explicit_billing_account_key",
    };
  }
  if (aliased !== null) {
    return {
      billingAccountKey: aliased,
      credentialFingerprint,
      source: "configured_shared_subscription_map",
    };
  }
  if (credentialFingerprint !== null) {
    return {
      billingAccountKey: credentialFingerprint,
      credentialFingerprint,
      source: "single_credential",
    };
  }
  throw new SeRankingCreditExhaustedError(
    "SE Ranking billing account identity is missing or unverified; billable paths require a verified billingAccountKey or credential fingerprint.",
  );
}
