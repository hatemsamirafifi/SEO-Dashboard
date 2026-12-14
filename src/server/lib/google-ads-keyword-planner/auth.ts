import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { symmetricDecrypt } from "better-auth/crypto";
import { getAuth } from "@/lib/auth";
import { db } from "@/db";
import { account } from "@/db/schema";
import { GOOGLE_ADS_OAUTH_PROVIDER_ID } from "@/shared/google-ads";
import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import {
  GOOGLE_ADS_KEYWORD_PLANNER_ENABLED_ENV,
  KeywordPlannerAuthError,
  KeywordPlannerDisabledError,
  isKeywordPlannerEnvEnabled,
  keywordPlannerSha256Hex,
} from "./types";

const ADWORDS_SCOPE = "https://www.googleapis.com/auth/adwords";

/** Google's OAuth 2.0 token endpoint (single attempt, zero retries path). */
const GOOGLE_OAUTH_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
/** Reuse safety margin: never hand out a token that dies within 30s. */
export const PLANNER_TOKEN_REUSE_SAFETY_MARGIN_MS = 30_000;
/** Stable non-secret fallback when no Google OAuth client is configured. */
export const GCP_PROJECT_CONTEXT_UNCONFIGURED = "gcp-project:unconfigured";

export type GoogleAdsGrantReference = {
  /** Google OAuth account id (`sub`) — the grant reference stored in config. */
  grantAccountId: string;
  maskedGrantAccountId: string;
  userId: string;
  hasAdwordsScope: boolean;
  hasRefreshToken: boolean;
  updatedAt: string;
  /** Strictly read-only offline token metadata (tokens are never exposed). */
  hasAccessToken: boolean;
  accessTokenExpiresAt: string | null;
  /**
   * True when the stored access token is missing, has no expiry, or expires
   * within 30s of `now` — i.e. minting would need a refresh (which only
   * happens under explicit `allowOAuthRefresh` authorization).
   */
  isAccessTokenExpired: boolean;
};

/**
 * Better Auth stores Google OAuth scopes comma-separated in D1
 * (`"https://www.googleapis.com/auth/adwords,openid,…"`), while Google token
 * responses use spaces. Splitting on `[\s,]+` recognizes both layouts.
 */
export function hasAdwordsScope(scope: string | null | undefined): boolean {
  return (scope ?? "").split(/[\s,]+/).includes(ADWORDS_SCOPE);
}

function maskGrantAccountId(value: string): string {
  if (value.length <= 8) return "••••••••";
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

function accessTokenExpired(
  row: { hasAccessToken: boolean; accessTokenExpiresAt: Date | null },
  now: Date,
): boolean {
  if (!row.hasAccessToken || !row.accessTokenExpiresAt) return true;
  const expiresAtMs =
    row.accessTokenExpiresAt instanceof Date
      ? row.accessTokenExpiresAt.getTime()
      : Date.parse(String(row.accessTokenExpiresAt));
  return (
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= now.getTime() + PLANNER_TOKEN_REUSE_SAFETY_MARGIN_MS
  );
}

/**
 * STRICTLY READ-ONLY inspection of the existing Better Auth `account` table
 * (provider_id = "google-ads"). Returns masked metadata only: tokens are
 * never returned, the table is never written, and nothing is refreshed or
 * exchanged. Used by the settings view and the read-only grant picker.
 */
export async function listAvailableGoogleAdsGrantsReadOnly(input: {
  userId: string;
}): Promise<GoogleAdsGrantReference[]> {
  const now = new Date();
  const rows = await db
    .select({
      accountId: account.accountId,
      userId: account.userId,
      scope: account.scope,
      hasRefreshToken: account.refreshToken,
      accessToken: account.accessToken,
      accessTokenExpiresAt: account.accessTokenExpiresAt,
      updatedAt: account.updatedAt,
    })
    .from(account)
    .where(
      and(
        eq(account.providerId, GOOGLE_ADS_OAUTH_PROVIDER_ID),
        eq(account.userId, input.userId),
      ),
    )
    .orderBy(desc(account.updatedAt))
    .limit(25);
  return rows.map((row) => {
    const hasAccessToken =
      typeof row.accessToken === "string" && row.accessToken !== "";
    return {
      grantAccountId: row.accountId,
      maskedGrantAccountId: maskGrantAccountId(row.accountId),
      userId: row.userId,
      hasAdwordsScope: hasAdwordsScope(row.scope),
      hasRefreshToken:
        row.hasRefreshToken !== null && row.hasRefreshToken !== "",
      updatedAt: row.updatedAt.toISOString(),
      hasAccessToken,
      accessTokenExpiresAt: row.accessTokenExpiresAt?.toISOString() ?? null,
      isAccessTokenExpired: accessTokenExpired(
        { hasAccessToken, accessTokenExpiresAt: row.accessTokenExpiresAt },
        now,
      ),
    };
  });
}

// ---------------------------------------------------------------------------
// Read-only token minting (zero writes to the legacy Better Auth account
// table, zero calls into Better Auth's mutating getAccessToken).
// ---------------------------------------------------------------------------

export type StoredGoogleAdsGrantRow = {
  scope: string | null;
  accessToken: string | null;
  accessTokenExpiresAt: Date | null;
  refreshToken: string | null;
};

/**
 * Default grant loader: a strictly read-only SELECT over the `account`
 * table (scope + stored tokens). `mintReadOnlyPlannerAccessToken` NEVER
 * calls `getAuth().api.getAccessToken(...)` because Better Auth's own
 * `getAccessToken` silently MUTATES the `account` table (it refreshes and
 * persists tokens). Tests may inject a custom `loadGrant`.
 */
export async function loadGoogleAdsGrantRow(input: {
  userId: string;
  grantAccountId: string;
}): Promise<StoredGoogleAdsGrantRow | null> {
  const rows = await db
    .select({
      scope: account.scope,
      accessToken: account.accessToken,
      accessTokenExpiresAt: account.accessTokenExpiresAt,
      refreshToken: account.refreshToken,
    })
    .from(account)
    .where(
      and(
        eq(account.providerId, GOOGLE_ADS_OAUTH_PROVIDER_ID),
        eq(account.userId, input.userId),
        eq(account.accountId, input.grantAccountId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

type TokenDecryptFn = (cipherText: string) => Promise<string>;

async function decryptWithAuthContext(cipherText: string): Promise<string> {
  const authCtx = await getAuth().$context;
  if (!authCtx.options.account?.encryptOAuthTokens) return cipherText;
  return symmetricDecrypt({
    key: authCtx.secretConfig as string,
    data: cipherText,
  });
}

async function decodeStoredToken(
  value: string,
  decrypt: TokenDecryptFn,
): Promise<string> {
  if (value === "") return "";
  try {
    return await decrypt(value);
  } catch {
    // Stored before the OAuth-token encryption gate was on (legacy
    // plaintext) — fall back cleanly to the stored value as-is.
    return value;
  }
}

export type MintedPlannerToken = {
  accessToken: string;
  expiresAt: string | null;
  /** True when an (explicitly authorized) OAuth refresh produced the token. */
  usedRefresh: boolean;
  /** True when Google returned a replacement refresh token (never persisted). */
  replacementRefreshTokenReturned: boolean;
};

const googleTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive().optional(),
  refresh_token: z.string().min(1).optional(),
});

/**
 * Mints a read-only planner access token WITHOUT touching Better Auth's
 * mutating token paths:
 *  - Path A: stored unexpired access token → decrypt read-only and reuse
 *    (ZERO DB writes, ZERO network calls).
 *  - Path B: expired/missing token → fail closed unless the caller passed
 *    explicit `allowOAuthRefresh: true` (default `false`).
 *  - Path C: only with explicit `allowOAuthRefresh`, decrypt the stored
 *    refresh token read-only and POST once directly to Google's token
 *    endpoint. The `account` table is never written, replacement refresh
 *    tokens are reported but never persisted, and no secrets are logged.
 * This function is ONLY invoked inside an explicit user-confirmed live
 * execution or an explicit manual connection test, and only after the
 * independent env kill switch is true and the referenced grant has the
 * adwords scope (verified read-only).
 */
export async function mintReadOnlyPlannerAccessToken(input: {
  userId: string;
  grantAccountId: string;
  tokenProvider?: () => Promise<string>;
  allowOAuthRefresh?: boolean;
  fetchFn?: typeof fetch;
  now?: Date;
  /** Test override for Better Auth token decryption. */
  decryptToken?: (cipherText: string) => Promise<string>;
  /** Test override for the read-only `account` row loader. */
  loadGrant?: (params: {
    userId: string;
    grantAccountId: string;
  }) => Promise<StoredGoogleAdsGrantRow | null>;
}): Promise<MintedPlannerToken> {
  if (input.tokenProvider) {
    return {
      accessToken: await input.tokenProvider(),
      expiresAt: null,
      usedRefresh: false,
      replacementRefreshTokenReturned: false,
    };
  }
  const envEnabled = isKeywordPlannerEnvEnabled(
    await getOptionalEnvValue(GOOGLE_ADS_KEYWORD_PLANNER_ENABLED_ENV),
  );
  if (!envEnabled) {
    throw new KeywordPlannerDisabledError(
      "GOOGLE_ADS_KEYWORD_PLANNER_ENABLED is not true; token minting is refused.",
    );
  }
  const grant = input.loadGrant
    ? await input.loadGrant({
        userId: input.userId,
        grantAccountId: input.grantAccountId,
      })
    : await loadGoogleAdsGrantRow({
        userId: input.userId,
        grantAccountId: input.grantAccountId,
      });
  if (!grant || !hasAdwordsScope(grant.scope)) {
    throw new KeywordPlannerAuthError(
      "The selected Google Ads grant does not belong to this user or lacks the adwords scope.",
      { billingOutcome: "released" },
    );
  }
  const now = input.now ?? new Date();
  const decrypt: TokenDecryptFn = input.decryptToken ?? decryptWithAuthContext;

  // ----- Path A: reuse the stored access token when still comfortably valid.
  if (typeof grant.accessToken === "string" && grant.accessToken !== "") {
    const expiresAtMs =
      grant.accessTokenExpiresAt instanceof Date
        ? grant.accessTokenExpiresAt.getTime()
        : grant.accessTokenExpiresAt
          ? Date.parse(String(grant.accessTokenExpiresAt))
          : Number.NaN;
    if (
      Number.isFinite(expiresAtMs) &&
      expiresAtMs > now.getTime() + PLANNER_TOKEN_REUSE_SAFETY_MARGIN_MS
    ) {
      const accessToken = await decodeStoredToken(grant.accessToken, decrypt);
      return {
        accessToken,
        expiresAt: new Date(expiresAtMs).toISOString(),
        usedRefresh: false,
        replacementRefreshTokenReturned: false,
      };
    }
  }

  // ----- Path B: fail closed unless refresh was explicitly authorized.
  if (input.allowOAuthRefresh !== true) {
    throw new KeywordPlannerAuthError(
      "Stored OAuth access token is expired and automatic OAuth refresh is disabled; explicit OAuth refresh authorization is required.",
      { billingOutcome: "released" },
    );
  }
  if (!(typeof grant.refreshToken === "string" && grant.refreshToken !== "")) {
    throw new KeywordPlannerAuthError(
      "The selected Google Ads grant has no refresh token available.",
      { billingOutcome: "released" },
    );
  }

  // ----- Path C: explicitly authorized read-only refresh (single attempt,
  // zero retries, zero DB writes, secrets never logged or stored).
  const clientId = await getOptionalEnvValue("GOOGLE_CLIENT_ID");
  const clientSecret = await getOptionalEnvValue("GOOGLE_CLIENT_SECRET");
  if (!clientId || !clientSecret) {
    throw new KeywordPlannerAuthError(
      "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not configured; OAuth refresh is not available.",
      { billingOutcome: "released" },
    );
  }
  const refreshToken = await decodeStoredToken(grant.refreshToken, decrypt);
  const fetchFn = input.fetchFn ?? fetch;
  let response: Response;
  try {
    response = await fetchFn(GOOGLE_OAUTH_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      }).toString(),
    });
  } catch (error: unknown) {
    throw new KeywordPlannerAuthError(
      "Google OAuth token refresh request failed.",
      {
        billingOutcome: "released",
        cause: error,
      },
    );
  }
  if (response.status < 200 || response.status >= 300) {
    throw new KeywordPlannerAuthError(
      `Google OAuth token refresh failed (HTTP ${response.status}).`,
      { billingOutcome: "released", status: response.status },
    );
  }
  let body: unknown;
  try {
    body = JSON.parse(await response.text());
  } catch {
    throw new KeywordPlannerAuthError(
      "Google OAuth token refresh returned a malformed body.",
      { billingOutcome: "released" },
    );
  }
  const parsed = googleTokenResponseSchema.safeParse(body);
  const accessToken = parsed.success ? parsed.data.access_token : undefined;
  if (!accessToken) {
    throw new KeywordPlannerAuthError(
      "Google OAuth token refresh did not return an access token.",
      { billingOutcome: "released" },
    );
  }
  const expiresIn = parsed.success ? parsed.data.expires_in : undefined;
  const expiresAt =
    expiresIn !== undefined
      ? new Date(now.getTime() + expiresIn * 1000).toISOString()
      : null;
  return {
    accessToken,
    expiresAt,
    usedRefresh: true,
    replacementRefreshTokenReturned: Boolean(
      parsed.success && parsed.data.refresh_token,
    ),
  };
}

// ---------------------------------------------------------------------------
// Cloud project context (non-secret identity binding)
// ---------------------------------------------------------------------------

/**
 * Non-secret, stable identifier for the Google Cloud OAuth project behind
 * `GOOGLE_CLIENT_ID` (`<projectNumber>-<hash>.apps.googleusercontent.com`).
 * Only the numeric project-number prefix is hashed — raw client ids are
 * never included, logged, or returned. Used for the independent
 * cloud-project operation ledger and confirmation-token binding.
 */
export async function resolveCloudProjectContext(input?: {
  clientId?: string | null;
}): Promise<string> {
  const clientId =
    input?.clientId !== undefined
      ? input.clientId
      : await getOptionalEnvValue("GOOGLE_CLIENT_ID");
  const projectNumber = (clientId ?? "").trim().match(/^(\d+)-/)?.[1];
  if (!projectNumber) return GCP_PROJECT_CONTEXT_UNCONFIGURED;
  const digest = await keywordPlannerSha256Hex(projectNumber);
  return `gcp-project:${digest.slice(0, 16)}`;
}
