import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DrizzleOrm from "drizzle-orm";
vi.mock("cloudflare:workers", () => ({ env: {} }));
import { KgrObservationRepository } from "./KgrObservationRepository";

const mocks = vi.hoisted(() => {
  const capturedChunks: string[][] = [];
  const selectWhere = vi.fn();
  const selectFrom = vi.fn(() => ({ where: selectWhere }));
  const select = vi.fn(() => ({ from: selectFrom }));
  return { capturedChunks, select, selectFrom, selectWhere };
});

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof DrizzleOrm>();
  return {
    ...actual,
    inArray: (column: unknown, values: unknown) => {
      if (Array.isArray(values)) {
        mocks.capturedChunks.push(values.map(String));
      }
      return actual.inArray(column as never, values as never);
    },
  };
});

vi.mock("@/db", () => ({
  db: {
    select: mocks.select,
  },
}));

describe("KgrObservationRepository.getObservationsForProjectKeywords", () => {
  beforeEach(() => {
    mocks.capturedChunks.length = 0;
    mocks.select.mockClear();
    mocks.selectFrom.mockClear();
    mocks.selectWhere.mockReset();
  });

  it("chunks 205 distinct Arabic keywords into <=80-item queries and merges all rows", async () => {
    const keywords = Array.from(
      { length: 205 },
      (_, index) => `تدفئة مركزية ${index + 1}`,
    );
    const inputKeywords = [
      ...keywords,
      "تدفئة مركزية 1",
      "   ",
      "",
      "تدفئة مركزية 205",
    ];

    mocks.selectWhere
      .mockResolvedValueOnce([
        { id: "obs-1", outboundQuery: "allintitle:تدفئة مركزية 1" },
      ])
      .mockResolvedValueOnce([
        { id: "obs-81", outboundQuery: "allintitle:تدفئة مركزية 81" },
      ])
      .mockResolvedValueOnce([
        { id: "obs-205", outboundQuery: "allintitle:تدفئة مركزية 205" },
      ]);

    const rows =
      await KgrObservationRepository.getObservationsForProjectKeywords({
        projectId: "proj-flier-heat",
        keywords: inputKeywords,
        locationCode: 2818,
        languageCode: "ar",
        provider: "brightdata",
      });

    expect(mocks.select).toHaveBeenCalledTimes(3);
    expect(mocks.capturedChunks.map((chunk) => chunk.length)).toEqual([
      80, 80, 45,
    ]);
    for (const chunk of mocks.capturedChunks) {
      expect(chunk.length).toBeLessThanOrEqual(80);
    }
    expect(rows.map((r) => r.id)).toEqual(["obs-1", "obs-81", "obs-205"]);
  });

  it("returns empty array without querying when no valid keywords exist", async () => {
    const rows =
      await KgrObservationRepository.getObservationsForProjectKeywords({
        projectId: "proj-flier-heat",
        keywords: ["", "   "],
        locationCode: 2818,
        languageCode: "ar",
      });

    expect(rows).toEqual([]);
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it.each([
    { count: 0, expectedChunks: [] as number[] },
    { count: 80, expectedChunks: [80] },
    { count: 81, expectedChunks: [80, 1] },
    { count: 105, expectedChunks: [80, 25] },
    { count: 205, expectedChunks: [80, 80, 45] },
    {
      count: 1000,
      expectedChunks: [80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 40],
    },
  ])(
    "enforces <=80 inArray bindings (<=84 total params < 100 D1 cap) for $count mixed Arabic/English keywords",
    async ({ count, expectedChunks }) => {
      const keywords = Array.from({ length: count }, (_, index) =>
        index % 2 === 0
          ? `تدفئة منزلية ${index + 1}`
          : `central heating ${index + 1}`,
      );
      if (count > 0) {
        keywords.push(keywords[0] ?? "", "   ", "");
      }
      for (const _ of expectedChunks) {
        mocks.selectWhere.mockResolvedValueOnce([]);
      }

      await KgrObservationRepository.getObservationsForProjectKeywords({
        projectId: "proj-flier-heat",
        keywords,
        locationCode: 2818,
        languageCode: "ar",
        provider: "brightdata",
      });

      expect(mocks.capturedChunks.map((c) => c.length)).toEqual(expectedChunks);
      for (const chunk of mocks.capturedChunks) {
        // 4 fixed conditions (projectId, locationCode, languageCode, provider) + chunk length
        expect(4 + chunk.length).toBeLessThanOrEqual(84);
        expect(4 + chunk.length).toBeLessThan(100);
      }
    },
  );
});
