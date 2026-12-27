// Deterministic complete-dataset paginator & aggregator for SAM-3.
//
// Processes ALL accessible rows server-side across multiple pages using stable
// row IDs/keys and cursor reconciliation — never dumping multi-MB raw arrays
// into the model context and never claiming 100% coverage when rows were
// omitted or unreachable.

export type DatasetCoverageReport = {
  totalAvailableRows: number | null;
  retrievedRows: number;
  processedRows: number;
  uniqueRows: number;
  duplicateRows: number;
  omittedRows: number;
  remainingRows: number | null;
  coveragePercent: number | null;
  pagesFetched: number;
  complete: boolean;
  nextCursor: string | null;
};

export type DatasetPage<T> = {
  rows: T[];
  totalAvailableRows?: number | null;
  hasMore: boolean;
  nextCursor: string | null;
};

export async function collectCompleteDataset<T>(input: {
  fetchPage: (cursor: string | null) => Promise<DatasetPage<T>>;
  rowKey: (row: T) => string;
  maxPages?: number;
  startCursor?: string | null;
}): Promise<{
  rows: T[];
  coverage: DatasetCoverageReport;
}> {
  const maxPages = Math.max(1, Math.min(200, input.maxPages ?? 50));
  const seenKeys = new Set<string>();
  const uniqueRows: T[] = [];
  let retrievedRows = 0;
  let duplicateRows = 0;
  let pagesFetched = 0;
  let totalAvailableRows: number | null = null;
  let cursor: string | null = input.startCursor ?? null;
  let hasMore = true;
  const seenCursors = new Set<string>();

  while (hasMore && pagesFetched < maxPages) {
    const cursorToken = cursor ?? "__START__";
    if (seenCursors.has(cursorToken)) break;
    seenCursors.add(cursorToken);

    const page = await input.fetchPage(cursor);
    pagesFetched += 1;
    retrievedRows += page.rows.length;
    if (
      typeof page.totalAvailableRows === "number" &&
      Number.isFinite(page.totalAvailableRows)
    ) {
      totalAvailableRows = Math.max(
        totalAvailableRows ?? 0,
        page.totalAvailableRows,
      );
    }

    for (const row of page.rows) {
      const key = input.rowKey(row);
      if (seenKeys.has(key)) {
        duplicateRows += 1;
      } else {
        seenKeys.add(key);
        uniqueRows.push(row);
      }
    }

    hasMore = page.hasMore && page.nextCursor !== null;
    cursor = page.nextCursor;
  }

  const remainingRows = hasMore
    ? totalAvailableRows !== null
      ? Math.max(0, totalAvailableRows - uniqueRows.length)
      : null
    : 0;
  const omittedRows = remainingRows ?? 0;
  const coveragePercent =
    totalAvailableRows !== null && totalAvailableRows > 0
      ? Math.min(
          100,
          Math.round((uniqueRows.length / totalAvailableRows) * 1000) / 10,
        )
      : !hasMore
        ? 100
        : null;

  return {
    rows: uniqueRows,
    coverage: {
      totalAvailableRows,
      retrievedRows,
      processedRows: uniqueRows.length,
      uniqueRows: uniqueRows.length,
      duplicateRows,
      omittedRows,
      remainingRows,
      coveragePercent,
      pagesFetched,
      complete: !hasMore && omittedRows === 0,
      nextCursor: hasMore ? cursor : null,
    },
  };
}

export type GscAggregateSummary = {
  coverage: DatasetCoverageReport;
  totalClicks: number;
  totalImpressions: number;
  avgPositionWeighted: number | null;
  topRows: Array<{
    key: string;
    clicks: number;
    impressions: number;
    ctr: number;
    position: number;
  }>;
  strikingDistanceRows: Array<{
    key: string;
    clicks: number;
    impressions: number;
    ctr: number;
    position: number;
  }>;
  longTailQueries: Array<{
    key: string;
    clicks: number;
    impressions: number;
    position: number;
  }>;
};

export function aggregateGscDataset(
  rows: ReadonlyArray<{
    keys?: string[];
    clicks: number;
    impressions: number;
    ctr: number;
    position: number;
  }>,
  coverage: DatasetCoverageReport,
): GscAggregateSummary {
  const normalized = rows.map((row) => ({
    key: row.keys?.join(" / ") ?? "(total)",
    clicks: row.clicks,
    impressions: row.impressions,
    ctr: row.ctr,
    position: row.position,
  }));
  const totalClicks = normalized.reduce((sum, r) => sum + r.clicks, 0);
  const totalImpressions = normalized.reduce(
    (sum, r) => sum + r.impressions,
    0,
  );
  const weightedPosSum = normalized.reduce(
    (sum, r) => sum + r.position * r.impressions,
    0,
  );
  const avgPositionWeighted =
    totalImpressions > 0
      ? Math.round((weightedPosSum / totalImpressions) * 100) / 100
      : null;

  const topRows = normalized
    .toSorted((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
    .slice(0, 30);

  const strikingDistanceRows = normalized
    .filter((r) => r.position >= 4 && r.position <= 20 && r.impressions > 0)
    .toSorted((a, b) => b.impressions - a.impressions)
    .slice(0, 30);

  const longTailQueries = normalized
    .filter((r) => r.key.trim().split(/\s+/).length >= 3)
    .toSorted((a, b) => b.impressions - a.impressions || b.clicks - a.clicks)
    .slice(0, 40)
    .map(({ key, clicks, impressions, position }) => ({
      key,
      clicks,
      impressions,
      position,
    }));

  return {
    coverage,
    totalClicks,
    totalImpressions,
    avgPositionWeighted,
    topRows,
    strikingDistanceRows,
    longTailQueries,
  };
}
