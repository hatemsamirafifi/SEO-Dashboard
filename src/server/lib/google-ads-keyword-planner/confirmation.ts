import { z } from "zod";
import {
  KeywordPlannerValidationError,
  type KeywordPlannerConfirmationPayload,
  type KeywordPlannerNetwork,
  type KeywordPlannerYearMonthRange,
} from "./types";
import { getPlannerCasBucket } from "./cas-storage";

/**
 * Durable SINGLE-USE confirmation tokens on ETag CAS
 * (`google-ads-keyword-planner:confirm:<token>`). A token is bound to every
 * execution field — organization, project, customer ids, grant reference,
 * Cloud project context, customer billing currency, the exact keyword list
 * (sorted, Arabic spelling preserved), fields, market, network, date range
 * and the authorized operation count — so changing the customer currency,
 * Cloud project context, customer id, manager id or OAuth grant invalidates
 * every previously issued token. Consumption CAS-marks `usedAt` so
 * concurrent consumers or replays after a worker restart are strictly
 * rejected (create-only issue; if-match consume).
 */

const CONFIRM_KEY_PREFIX = "google-ads-keyword-planner:confirm:";
const CONSUME_TTL_FLOOR_SECONDS = 60;

export type KeywordPlannerConfirmationBounds = {
  organizationId: string;
  projectId: string | null;
  customerId: string;
  loginCustomerId: string | null;
  grantAccountId: string | null;
  /** Non-secret Cloud project context bound to the execution. */
  cloudProjectContext: string;
  /** The research customer's billing currency (3-letter ISO). */
  billingCurrencyCode: string;
  keywords: string[];
  fields: string[];
  locationCode: number;
  languageCode: string;
  network: KeywordPlannerNetwork;
  yearMonthRange: KeywordPlannerYearMonthRange;
  maxOperations: number;
};

const payloadSchema = z.object({
  token: z.string().min(8),
  organizationId: z.string().min(1),
  projectId: z.string().nullable(),
  customerId: z.string().regex(/^\d{10}$/),
  loginCustomerId: z
    .string()
    .regex(/^\d{10}$/)
    .nullable(),
  grantAccountId: z.string().min(1).nullable(),
  cloudProjectContext: z.string().min(1),
  billingCurrencyCode: z.string().regex(/^[A-Z]{3}$/),
  keywords: z.array(z.string().min(1)).min(1).max(1000),
  fields: z.array(z.string().min(1)).max(64),
  locationCode: z.number().int(),
  languageCode: z.string().min(1),
  network: z.enum(["GOOGLE_SEARCH", "GOOGLE_SEARCH_AND_PARTNERS"]),
  yearMonthRange: z.object({
    start: z.object({ year: z.number().int(), month: z.number().int() }),
    end: z.object({ year: z.number().int(), month: z.number().int() }),
  }),
  maxOperations: z.number().int().min(1).max(5),
  createdAt: z.string(),
  expiresAt: z.string(),
  usedAt: z.string().nullable(),
});

function buildConfirmationKey(token: string): string {
  return `${CONFIRM_KEY_PREFIX}${token}`;
}

function sortedKeywordJson(keywords: string[]): string {
  return JSON.stringify(keywords.toSorted());
}

function boundFieldMismatch(
  payload: KeywordPlannerConfirmationPayload,
  bounds: KeywordPlannerConfirmationBounds,
): string | null {
  if (payload.organizationId !== bounds.organizationId) return "organization";
  if (payload.projectId !== bounds.projectId) return "project";
  if (payload.customerId !== bounds.customerId) return "customerId";
  if (payload.loginCustomerId !== bounds.loginCustomerId)
    return "loginCustomerId";
  if (payload.grantAccountId !== bounds.grantAccountId) return "grantAccountId";
  if (payload.cloudProjectContext !== bounds.cloudProjectContext)
    return "cloudProjectContext";
  if (payload.billingCurrencyCode !== bounds.billingCurrencyCode)
    return "billingCurrencyCode";
  if (
    sortedKeywordJson(payload.keywords) !== sortedKeywordJson(bounds.keywords)
  )
    return "keywords";
  if (
    JSON.stringify(payload.fields.toSorted()) !==
    JSON.stringify(bounds.fields.toSorted())
  ) {
    return "fields";
  }
  if (payload.locationCode !== bounds.locationCode) return "locationCode";
  if (payload.languageCode !== bounds.languageCode) return "languageCode";
  if (payload.network !== bounds.network) return "network";
  if (
    JSON.stringify(payload.yearMonthRange) !==
    JSON.stringify(bounds.yearMonthRange)
  )
    return "yearMonthRange";
  if (payload.maxOperations !== bounds.maxOperations) return "maxOperations";
  return null;
}

export async function issueKeywordPlannerConfirmationToken(input: {
  bounds: KeywordPlannerConfirmationBounds;
  ttlMs?: number;
  now?: Date;
}): Promise<{ token: string; expiresAt: string }> {
  const now = input.now ?? new Date();
  const ttlMs = Math.min(
    3_600_000,
    Math.max(30_000, Math.round(input.ttlMs ?? 600_000)),
  );
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = crypto.randomUUID();
    const payload: KeywordPlannerConfirmationPayload = {
      token,
      organizationId: input.bounds.organizationId,
      projectId: input.bounds.projectId,
      customerId: input.bounds.customerId,
      loginCustomerId: input.bounds.loginCustomerId,
      grantAccountId: input.bounds.grantAccountId,
      cloudProjectContext: input.bounds.cloudProjectContext,
      billingCurrencyCode: input.bounds.billingCurrencyCode,
      keywords: input.bounds.keywords,
      fields: input.bounds.fields,
      locationCode: input.bounds.locationCode,
      languageCode: input.bounds.languageCode,
      network: input.bounds.network,
      yearMonthRange: input.bounds.yearMonthRange,
      maxOperations: input.bounds.maxOperations,
      createdAt: now.toISOString(),
      expiresAt,
      usedAt: null,
    };
    const parsed = payloadSchema.safeParse(payload);
    if (!parsed.success) {
      throw new KeywordPlannerValidationError(
        "Confirmation token payload is invalid.",
      );
    }
    const bucket = getPlannerCasBucket(buildConfirmationKey(token));
    // Create-only write: a colliding token must never overwrite anything.
    const created = await bucket.casWrite(
      parsed.data,
      null,
      Math.ceil(ttlMs / 1000),
    );
    if (created) return { token, expiresAt };
  }
  throw new KeywordPlannerValidationError(
    "Confirmation token issuance failed: token collision persisted across retries.",
  );
}

export async function verifyAndConsumeKeywordPlannerConfirmationToken(input: {
  token: string;
  bounds: KeywordPlannerConfirmationBounds;
  now?: Date;
}): Promise<KeywordPlannerConfirmationPayload> {
  const now = input.now ?? new Date();
  const bucket = getPlannerCasBucket(buildConfirmationKey(input.token));
  const read = await bucket.read();
  const parsed = payloadSchema.safeParse(read.data);
  if (!parsed.success) {
    throw new KeywordPlannerValidationError(
      "Confirmation token was not found or is malformed.",
    );
  }
  const payload = parsed.data;
  const expiresAtMs = Date.parse(payload.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now.getTime()) {
    throw new KeywordPlannerValidationError("Confirmation token has expired.");
  }
  if (payload.usedAt !== null) {
    throw new KeywordPlannerValidationError(
      "Confirmation token has already been used.",
    );
  }
  const mismatch = boundFieldMismatch(payload, input.bounds);
  if (mismatch !== null) {
    throw new KeywordPlannerValidationError(
      `Confirmation token does not match the request (mismatched: ${mismatch}).`,
    );
  }
  const consumed: KeywordPlannerConfirmationPayload = {
    ...payload,
    usedAt: now.toISOString(),
  };
  // If-match consume: concurrent consumers or post-restart replays lose.
  const won = await bucket.casWrite(
    consumed,
    read.etag,
    CONSUME_TTL_FLOOR_SECONDS,
  );
  if (!won) {
    throw new KeywordPlannerValidationError(
      "Confirmation token was consumed concurrently by another request.",
    );
  }
  return payload;
}
