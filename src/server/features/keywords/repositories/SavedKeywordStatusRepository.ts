import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { savedKeywords } from "@/db/schema";

// D1 caps bound parameters at 100 per statement; leave headroom for the
// projectId filter.
const QUERY_CHUNK_SIZE = 80;

/**
 * Read-only status lookup for the unified research table: match saved rows by
 * their normalized text (`normalizeKeyword`: trim + lowercase, mirroring what
 * saveKeywords persists) inside one project market, without pagination or
 * enrichment. All rows whose stored lowercase text equals a candidate are
 * returned — including case-variant legacy duplicates that pre-date the
 * unique index — so callers can report normalized duplicate matches. No
 * provider calls, no mutations.
 */
async function listSavedKeywordMatchesByNormalizedKeyword(params: {
  projectId: string;
  locationCode: number;
  languageCode: string;
  normalizedKeywords: string[];
}) {
  if (params.normalizedKeywords.length === 0) return [];
  const rows: Array<{
    id: string;
    keyword: string;
    locationCode: number;
    languageCode: string;
  }> = [];
  for (let i = 0; i < params.normalizedKeywords.length; i += QUERY_CHUNK_SIZE) {
    const chunk = params.normalizedKeywords.slice(i, i + QUERY_CHUNK_SIZE);
    rows.push(
      ...(await db
        .select({
          id: savedKeywords.id,
          keyword: savedKeywords.keyword,
          locationCode: savedKeywords.locationCode,
          languageCode: savedKeywords.languageCode,
        })
        .from(savedKeywords)
        .where(
          and(
            eq(savedKeywords.projectId, params.projectId),
            eq(savedKeywords.locationCode, params.locationCode),
            eq(savedKeywords.languageCode, params.languageCode),
            inArray(sql`lower(${savedKeywords.keyword})`, chunk),
          ),
        )),
    );
  }
  return rows;
}

export const SavedKeywordStatusRepository = {
  listSavedKeywordMatchesByNormalizedKeyword,
} as const;
