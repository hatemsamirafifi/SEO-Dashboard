/**
 * Stage A Native SERP KD bounded Serper executor (`candidate_a_only`).
 *
 * Sends at most 20 sequential `/search` requests (1000ms spacing, 0 retries,
 * no `device` field). Each request is preceded by a `reserved` row and resolved
 * to `committed` / `released` / `uncertain`. Stops immediately on the first
 * auth/402/403/429/other non-200 or network failure.
 */
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import {
  STAGE_A_NATIVE_KD_MANIFEST,
  type StageAManifestRow,
} from "@/server/lib/keyword-difficulty/stage-a-native-kd-manifest";
import {
  hasVerifiedNonChargeEvidence,
  parseOrganicResults,
  parseSerperCredits,
  parseSerperFeatures,
  tryParseJson,
  STAGE_A_MAX_SERPER_REQUESTS,
  STAGE_A_ORGANIZATION_ID,
  STAGE_A_PROJECT_ID,
  STAGE_A_SERPER_ENDPOINT,
  type OrganicItem,
  type SerperCredentials,
  type SerpFeatures,
} from "./stage-a-live-report-helpers";

export type KeywordSerp = {
  row: StageAManifestRow;
  serpObservedAt: string;
  serpFeatures: SerpFeatures;
  items: OrganicItem[];
  creditsReported: number | null;
};

export type SerperRun = {
  keywordSerps: KeywordSerp[];
  requestsSent: number;
  creditsReportedTotal: number;
  creditsFallbackCount: number;
  stopped: {
    reason: string;
    httpStatus: number | null;
    keywordId: string | null;
  } | null;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function insertReservation(
  db: DatabaseSync,
  input: {
    id: string;
    accountHash: string;
    requestFingerprint: string;
    dayKey: string;
    monthKey: string;
    expiresAt: string;
    createdAt: string;
  },
): void {
  db.prepare(
    `INSERT INTO serper_quota_reservations
       (id, organization_id, account_hash, project_id, operation_type, reserved_units,
        status, request_fingerprint, day_key, month_key, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'google_search', 1, 'reserved', ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    STAGE_A_ORGANIZATION_ID,
    input.accountHash,
    STAGE_A_PROJECT_ID,
    input.requestFingerprint,
    input.dayKey,
    input.monthKey,
    input.expiresAt,
    input.createdAt,
    input.createdAt,
  );
}

function updateReservation(
  db: DatabaseSync,
  input: {
    id: string;
    status: "committed" | "released" | "uncertain";
    verifiedUnits: number | null;
    errorMessage: string | null;
  },
): void {
  db.prepare(
    `UPDATE serper_quota_reservations
        SET status = ?, verified_units = ?, error_message = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    input.status,
    input.verifiedUnits,
    input.errorMessage,
    new Date().toISOString(),
    input.id,
  );
}

function insertUsageEvent(
  db: DatabaseSync,
  input: {
    accountHash: string;
    reservationId: string;
    credits: number;
    keywordId: string;
    itemCount: number;
    dayKey: string;
    monthKey: string;
    createdAt: string;
  },
): void {
  db.prepare(
    `INSERT INTO serper_usage_events
       (id, organization_id, account_hash, project_id, reservation_id, operation_type,
        cache_hit, units_consumed, provider_reported_credits, status, summary, day_key, month_key, created_at)
     VALUES (?, ?, ?, ?, ?, 'google_search', 0, 1, ?, 'success', ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    STAGE_A_ORGANIZATION_ID,
    input.accountHash,
    STAGE_A_PROJECT_ID,
    input.reservationId,
    input.credits,
    `stage_a_pilot:${input.keywordId}:organic=${input.itemCount}`,
    input.dayKey,
    input.monthKey,
    input.createdAt,
  );
}

export async function executeSerper(input: {
  db: DatabaseSync;
  credentials: SerperCredentials;
  accountHash: string;
}): Promise<SerperRun> {
  const keywordSerps: KeywordSerp[] = [];
  let requestsSent = 0;
  let creditsReportedTotal = 0;
  let creditsFallbackCount = 0;
  let stopped: SerperRun["stopped"] = null;
  let lastCallStartMs = 0;

  for (const row of STAGE_A_NATIVE_KD_MANIFEST) {
    if (requestsSent >= STAGE_A_MAX_SERPER_REQUESTS) break;
    if (lastCallStartMs > 0) {
      const waitMs = 1000 - (Date.now() - lastCallStartMs);
      if (waitMs > 0) await sleep(waitMs);
    }
    const now = new Date();
    const dayKey = now.toISOString().slice(0, 10);
    const monthKey = now.toISOString().slice(0, 7);
    const reservationId = randomUUID();
    const locationName = row.countryCode === "EG" ? "Egypt" : "Saudi Arabia";
    const requestFingerprint = createHash("sha256")
      .update(
        `${row.id}|${row.keyword}|${row.gl}|${row.hl}|${locationName}|10|1`,
      )
      .digest("hex");
    insertReservation(input.db, {
      id: reservationId,
      accountHash: input.accountHash,
      requestFingerprint,
      dayKey,
      monthKey,
      expiresAt: new Date(now.getTime() + 120_000).toISOString(),
      createdAt: now.toISOString(),
    });
    lastCallStartMs = Date.now();
    requestsSent += 1;

    let status = 0;
    let bodyText = "";
    try {
      const response = await fetch(STAGE_A_SERPER_ENDPOINT, {
        method: "POST",
        headers: {
          "X-API-KEY": input.credentials.apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          q: row.keyword,
          gl: row.gl,
          hl: row.hl,
          location: locationName,
          num: 10,
          page: 1,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      status = response.status;
      bodyText = await response.text();
    } catch (error) {
      updateReservation(input.db, {
        id: reservationId,
        status: "uncertain",
        verifiedUnits: null,
        errorMessage: messageOf(error).slice(0, 500),
      });
      stopped = {
        reason: "network_error",
        httpStatus: null,
        keywordId: row.id,
      };
      break;
    }

    if (status !== 200) {
      const released = hasVerifiedNonChargeEvidence(status, bodyText);
      updateReservation(input.db, {
        id: reservationId,
        status: released ? "released" : "uncertain",
        verifiedUnits: null,
        errorMessage: bodyText.slice(0, 500),
      });
      stopped = {
        reason: `http_${status}`,
        httpStatus: status,
        keywordId: row.id,
      };
      break;
    }

    const data = tryParseJson(bodyText);
    const items = parseOrganicResults(data);
    const serpFeatures = parseSerperFeatures(data);
    const credits = parseSerperCredits(data);
    const verifiedUnits = credits ?? 1;
    updateReservation(input.db, {
      id: reservationId,
      status: "committed",
      verifiedUnits,
      errorMessage: null,
    });
    insertUsageEvent(input.db, {
      accountHash: input.accountHash,
      reservationId,
      credits: verifiedUnits,
      keywordId: row.id,
      itemCount: items.length,
      dayKey,
      monthKey,
      createdAt: new Date().toISOString(),
    });
    creditsReportedTotal += verifiedUnits;
    if (credits === null) creditsFallbackCount += 1;
    keywordSerps.push({
      row,
      serpObservedAt: new Date().toISOString(),
      serpFeatures,
      items,
      creditsReported: credits,
    });
  }

  return {
    keywordSerps,
    requestsSent,
    creditsReportedTotal,
    creditsFallbackCount,
    stopped,
  };
}
