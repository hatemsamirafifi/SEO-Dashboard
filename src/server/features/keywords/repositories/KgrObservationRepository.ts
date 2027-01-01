import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { kgrAllintitleObservations } from "@/db/schema";
import { buildAllintitleQuery } from "@/shared/kgr";

export type KgrObservationRecord =
  typeof kgrAllintitleObservations.$inferSelect;

/** Outcome of a monotonic historical-observation upsert. */
export type UpsertHistoricalObservationOutcome =
  | "inserted"
  | "updated"
  | "skipped_newer_or_equal";

export type UpsertHistoricalObservationInput = {
  projectId: string;
  keyword: string;
  outboundQuery: string;
  countryCode: string;
  locationCode: number;
  languageCode: string;
  allintitleCount: number;
  provider: string;
  observedAt: string;
  expiresAt: string;
  confidence: string;
  providerAccountHash: string | null;
  querySemanticsVersion: string;
  lastAttemptStatus: string;
};

const QUERY_CHUNK_SIZE = 80;

export const KgrObservationRepository = {
  async getObservationsForProjectKeywords(input: {
    projectId: string;
    keywords: string[];
    locationCode: number;
    languageCode: string;
    provider?: string;
  }): Promise<KgrObservationRecord[]> {
    const queries = [
      ...new Set(
        input.keywords
          .map((kw) => buildAllintitleQuery(kw))
          .filter((q) => q.length > "allintitle:".length),
      ),
    ];
    if (queries.length === 0) return [];

    const baseConditions = [
      eq(kgrAllintitleObservations.projectId, input.projectId),
      eq(kgrAllintitleObservations.locationCode, input.locationCode),
      eq(kgrAllintitleObservations.languageCode, input.languageCode),
    ];
    if (input.provider) {
      baseConditions.push(
        eq(kgrAllintitleObservations.provider, input.provider),
      );
    }

    const rows: KgrObservationRecord[] = [];
    for (let i = 0; i < queries.length; i += QUERY_CHUNK_SIZE) {
      const chunk = queries.slice(i, i + QUERY_CHUNK_SIZE);
      const matches = await db
        .select()
        .from(kgrAllintitleObservations)
        .where(
          and(
            ...baseConditions,
            inArray(kgrAllintitleObservations.outboundQuery, chunk),
          ),
        );
      rows.push(...matches);
    }
    return rows;
  },

  async listObservationsForProject(input: {
    projectId: string;
    locationCode?: number;
    languageCode?: string;
    limit?: number;
  }): Promise<KgrObservationRecord[]> {
    const conditions = [
      eq(kgrAllintitleObservations.projectId, input.projectId),
    ];
    if (input.locationCode != null) {
      conditions.push(
        eq(kgrAllintitleObservations.locationCode, input.locationCode),
      );
    }
    if (input.languageCode) {
      conditions.push(
        eq(kgrAllintitleObservations.languageCode, input.languageCode),
      );
    }

    return db
      .select()
      .from(kgrAllintitleObservations)
      .where(and(...conditions))
      .orderBy(desc(kgrAllintitleObservations.observedAt))
      .limit(input.limit ?? 200);
  },

  async upsertValidObservation(input: {
    projectId: string;
    keyword: string;
    outboundQuery: string;
    countryCode: string;
    locationCode: number;
    languageCode: string;
    allintitleCount: number;
    provider: string;
    observedAt: string;
    expiresAt: string;
    confidence: string;
    providerAccountHash: string | null;
    querySemanticsVersion: string;
  }): Promise<void> {
    const nowIso = new Date().toISOString();
    await db
      .insert(kgrAllintitleObservations)
      .values({
        id: crypto.randomUUID(),
        projectId: input.projectId,
        keyword: input.keyword.normalize("NFC").trim(),
        outboundQuery: input.outboundQuery,
        countryCode: input.countryCode,
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        searchEngine: "google",
        device: "desktop",
        allintitleCount: input.allintitleCount,
        provider: input.provider,
        observedAt: input.observedAt,
        expiresAt: input.expiresAt,
        confidence: input.confidence,
        validationStatus: "AVAILABLE",
        providerAccountHash: input.providerAccountHash,
        querySemanticsVersion: input.querySemanticsVersion,
        isStale: false,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: nowIso,
        lastErrorReason: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .onConflictDoUpdate({
        target: [
          kgrAllintitleObservations.projectId,
          kgrAllintitleObservations.outboundQuery,
          kgrAllintitleObservations.locationCode,
          kgrAllintitleObservations.languageCode,
          kgrAllintitleObservations.searchEngine,
          kgrAllintitleObservations.device,
          kgrAllintitleObservations.provider,
        ],
        set: {
          keyword: input.keyword.normalize("NFC").trim(),
          countryCode: input.countryCode,
          allintitleCount: input.allintitleCount,
          observedAt: input.observedAt,
          expiresAt: input.expiresAt,
          confidence: input.confidence,
          validationStatus: "AVAILABLE",
          providerAccountHash: input.providerAccountHash,
          querySemanticsVersion: input.querySemanticsVersion,
          isStale: false,
          lastAttemptStatus: "AVAILABLE",
          lastAttemptAt: nowIso,
          lastErrorReason: null,
          updatedAt: nowIso,
        },
      });
  },

  /**
   * Preserves last-known valid `allintitleCount` and `observedAt` while marking
   * the observation stale when a refresh attempt fails or returns malformed data.
   */
  async recordFailedAttemptPreservingLastValid(input: {
    projectId: string;
    keyword: string;
    outboundQuery: string;
    countryCode: string;
    locationCode: number;
    languageCode: string;
    provider: string;
    providerAccountHash: string | null;
    querySemanticsVersion: string;
    attemptStatus: string;
    errorReason: string | null;
  }): Promise<void> {
    const nowIso = new Date().toISOString();
    const existing = await db
      .select()
      .from(kgrAllintitleObservations)
      .where(
        and(
          eq(kgrAllintitleObservations.projectId, input.projectId),
          eq(kgrAllintitleObservations.outboundQuery, input.outboundQuery),
          eq(kgrAllintitleObservations.locationCode, input.locationCode),
          eq(kgrAllintitleObservations.languageCode, input.languageCode),
          eq(kgrAllintitleObservations.searchEngine, "google"),
          eq(kgrAllintitleObservations.device, "desktop"),
          eq(kgrAllintitleObservations.provider, input.provider),
        ),
      )
      .limit(1);

    if (existing.length > 0 && existing[0].allintitleCount !== null) {
      await db
        .update(kgrAllintitleObservations)
        .set({
          isStale: true,
          lastAttemptStatus: input.attemptStatus,
          lastAttemptAt: nowIso,
          lastErrorReason: input.errorReason,
          updatedAt: nowIso,
        })
        .where(eq(kgrAllintitleObservations.id, existing[0].id));
      return;
    }

    await db
      .insert(kgrAllintitleObservations)
      .values({
        id: crypto.randomUUID(),
        projectId: input.projectId,
        keyword: input.keyword.normalize("NFC").trim(),
        outboundQuery: input.outboundQuery,
        countryCode: input.countryCode,
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        searchEngine: "google",
        device: "desktop",
        allintitleCount: null,
        provider: input.provider,
        observedAt: null,
        expiresAt: null,
        confidence: "unavailable",
        validationStatus: input.attemptStatus,
        providerAccountHash: input.providerAccountHash,
        querySemanticsVersion: input.querySemanticsVersion,
        isStale: false,
        lastAttemptStatus: input.attemptStatus,
        lastAttemptAt: nowIso,
        lastErrorReason: input.errorReason,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .onConflictDoUpdate({
        target: [
          kgrAllintitleObservations.projectId,
          kgrAllintitleObservations.outboundQuery,
          kgrAllintitleObservations.locationCode,
          kgrAllintitleObservations.languageCode,
          kgrAllintitleObservations.searchEngine,
          kgrAllintitleObservations.device,
          kgrAllintitleObservations.provider,
        ],
        set: {
          validationStatus: input.attemptStatus,
          lastAttemptStatus: input.attemptStatus,
          lastAttemptAt: nowIso,
          lastErrorReason: input.errorReason,
          updatedAt: nowIso,
        },
      });
  },

  /**
   * Idempotent, monotonic upsert for historical (already-observed) KGR
   * counts. NEVER overwrites an existing valid (`validationStatus ===
   * "AVAILABLE"` and `allintitleCount !== null`) observation whose
   * `observedAt` is non-null and at least as new as the incoming one —
   * such rows return `"skipped_newer_or_equal"`. Older or unverified rows
   * are replaced (`"updated"`); missing rows are inserted (`"inserted"`).
   */
  async upsertHistoricalObservationIfNewer(
    input: UpsertHistoricalObservationInput,
  ): Promise<UpsertHistoricalObservationOutcome> {
    const nowIso = new Date().toISOString();
    const existing = await db
      .select()
      .from(kgrAllintitleObservations)
      .where(
        and(
          eq(kgrAllintitleObservations.projectId, input.projectId),
          eq(kgrAllintitleObservations.outboundQuery, input.outboundQuery),
          eq(kgrAllintitleObservations.locationCode, input.locationCode),
          eq(kgrAllintitleObservations.languageCode, input.languageCode),
          eq(kgrAllintitleObservations.searchEngine, "google"),
          eq(kgrAllintitleObservations.device, "desktop"),
          eq(kgrAllintitleObservations.provider, input.provider),
        ),
      )
      .limit(1);

    const incomingObservedMs = Date.parse(input.observedAt);
    if (existing.length > 0) {
      const row = existing[0];
      const existingValid =
        row.validationStatus === "AVAILABLE" && row.allintitleCount !== null;
      const existingObservedMs = row.observedAt
        ? Date.parse(row.observedAt)
        : Number.NaN;
      if (
        existingValid &&
        row.observedAt !== null &&
        Number.isFinite(existingObservedMs) &&
        Number.isFinite(incomingObservedMs) &&
        existingObservedMs >= incomingObservedMs
      ) {
        return "skipped_newer_or_equal";
      }
      await db
        .update(kgrAllintitleObservations)
        .set({
          keyword: input.keyword.normalize("NFC").trim(),
          countryCode: input.countryCode,
          allintitleCount: input.allintitleCount,
          observedAt: input.observedAt,
          expiresAt: input.expiresAt,
          confidence: input.confidence,
          validationStatus: "AVAILABLE",
          providerAccountHash: input.providerAccountHash,
          querySemanticsVersion: input.querySemanticsVersion,
          isStale: false,
          lastAttemptStatus: input.lastAttemptStatus,
          lastAttemptAt: nowIso,
          lastErrorReason: null,
          updatedAt: nowIso,
        })
        .where(eq(kgrAllintitleObservations.id, row.id));
      return "updated";
    }

    await db.insert(kgrAllintitleObservations).values({
      id: crypto.randomUUID(),
      projectId: input.projectId,
      keyword: input.keyword.normalize("NFC").trim(),
      outboundQuery: input.outboundQuery,
      countryCode: input.countryCode,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      searchEngine: "google",
      device: "desktop",
      allintitleCount: input.allintitleCount,
      provider: input.provider,
      observedAt: input.observedAt,
      expiresAt: input.expiresAt,
      confidence: input.confidence,
      validationStatus: "AVAILABLE",
      providerAccountHash: input.providerAccountHash,
      querySemanticsVersion: input.querySemanticsVersion,
      isStale: false,
      lastAttemptStatus: input.lastAttemptStatus,
      lastAttemptAt: nowIso,
      lastErrorReason: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return "inserted";
  },

  /**
   * Safe batch wrapper for historical imports: sequential monotonic upserts
   * with per-row error isolation. A failing row never aborts the batch;
   * its outcome is reported as `"error"` with the failure message.
   */
  async importHistoricalObservationsSafely(input: {
    observations: UpsertHistoricalObservationInput[];
  }): Promise<
    Array<{
      observation: UpsertHistoricalObservationInput;
      outcome: UpsertHistoricalObservationOutcome | "error";
      error?: string;
    }>
  > {
    const results: Array<{
      observation: UpsertHistoricalObservationInput;
      outcome: UpsertHistoricalObservationOutcome | "error";
      error?: string;
    }> = [];
    for (const observation of input.observations) {
      try {
        const outcome =
          await this.upsertHistoricalObservationIfNewer(observation);
        results.push({ observation, outcome });
      } catch (error) {
        results.push({
          observation,
          outcome: "error",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return results;
  },
} as const;
