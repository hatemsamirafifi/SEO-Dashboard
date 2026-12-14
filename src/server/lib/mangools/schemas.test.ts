import { describe, expect, it } from "vitest";
import {
  mangoolsKdCalculationResultSchema,
  mangoolsLimitsRawResponseSchema,
  mangoolsSerpRawResponseSchema,
  linkMinerRawResponseSchema,
  siteProfilerRawResponseSchema,
  keywordGapRawResponseSchema,
  mangoolsSerpMetadataStatusSchema,
} from "./schemas";
import {
  VERIFIED_EGYPT_DESKTOP_FIXTURE,
  ZERO_KD_FIXTURE,
  VERIFIED_MANGOOLS_LIMITS_FIXTURE,
  VERIFIED_LINKMINER_LINKS_FIXTURE,
  VERIFIED_SITEPROFILER_OVERVIEW_FIXTURE,
  VERIFIED_KEYWORD_GAP_FIXTURE,
  PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
  PHASE2C_NESTED_METADATA_FIXTURE,
  PHASE2C_TOP_LEVEL_OVERRIDE_FIXTURE,
  PHASE2C_TOP_LEVEL_NULL_OVERRIDE_FIXTURE,
  PHASE2C_NULL_METADATA_FIXTURE,
  PHASE2C_MISSING_METADATA_FIXTURE,
  PHASE2C_UNKNOWN_SHAPE_METADATA_FIXTURE,
  PHASE2C_NON_ORGANIC_ITEMS_FIXTURE,
  PHASE2C_COMPLETE_AUTHORITY_METRICS_FIXTURE,
  PHASE2C_MISSING_AND_HOST_ROOT_URLS_FIXTURE,
} from "./fixtures/mangools-serp-fixture";
import { MangoolsClient } from "./client";

describe("Mangools Zod Schemas Validation", () => {
  it("validates verified live KD=18 SERP fixture", () => {
    const parsed = mangoolsSerpRawResponseSchema.parse(
      VERIFIED_EGYPT_DESKTOP_FIXTURE,
    );
    expect(parsed.serp?.rank).toBe(18);
    expect(parsed.serp?.results).toHaveLength(10);
  });

  it("validates KD=0 zero-difficulty fixture (valid numeric 0)", () => {
    const parsed = mangoolsSerpRawResponseSchema.parse(ZERO_KD_FIXTURE);
    expect(parsed.serp?.rank).toBe(0);
  });

  it("validates limits response schema", () => {
    const parsed = mangoolsLimitsRawResponseSchema.parse(
      VERIFIED_MANGOOLS_LIMITS_FIXTURE,
    );
    expect(parsed.api_quota?.remaining).toBe(99);
    expect(parsed.pools?.serps?.remaining).toBe(99);
  });

  it("validates LinkMiner backlinks response fixture", () => {
    const parsed = linkMinerRawResponseSchema.parse(
      VERIFIED_LINKMINER_LINKS_FIXTURE,
    );
    expect(parsed.data?.links?.length).toBeGreaterThan(0);
    expect(parsed.data?.links?.[0]?.da).toBe(38);
    expect(parsed.data?.links?.[0]?.nofollow).toBe(false);
  });

  it("validates SiteProfiler overview response fixture", () => {
    const parsed = siteProfilerRawResponseSchema.parse(
      VERIFIED_SITEPROFILER_OVERVIEW_FIXTURE,
    );
    expect(parsed.data?.da).toBe(32);
    expect(parsed.data?.pa).toBe(24);
    expect(parsed.data?.backlinks_count).toBe(42);
    expect(parsed.data?.referring_domains_count).toBe(18);
  });

  it("validates Keyword Gap response fixture", () => {
    const parsed = keywordGapRawResponseSchema.parse(
      VERIFIED_KEYWORD_GAP_FIXTURE,
    );
    expect(parsed.data?.keywords?.length).toBeGreaterThan(0);
    expect(parsed.data?.keywords?.[0]?.kw).toBe(
      "أسعار النجيل الصناعي للملاعب في مصر",
    );
    expect(parsed.data?.keywords?.[0]?.volume).toBe(2400);
  });
});

describe("Mangools Phase 2C synthetic fixtures & schema contracts", () => {
  const PHASE2C_SERP_FIXTURES = {
    top_level: PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
    nested: PHASE2C_NESTED_METADATA_FIXTURE,
    top_level_override: PHASE2C_TOP_LEVEL_OVERRIDE_FIXTURE,
    top_level_null_override: PHASE2C_TOP_LEVEL_NULL_OVERRIDE_FIXTURE,
    null_metadata: PHASE2C_NULL_METADATA_FIXTURE,
    missing_metadata: PHASE2C_MISSING_METADATA_FIXTURE,
    unknown_shape: PHASE2C_UNKNOWN_SHAPE_METADATA_FIXTURE,
    non_organic: PHASE2C_NON_ORGANIC_ITEMS_FIXTURE,
    authority_metrics: PHASE2C_COMPLETE_AUTHORITY_METRICS_FIXTURE,
    url_edges: PHASE2C_MISSING_AND_HOST_ROOT_URLS_FIXTURE,
  };

  it("validates all Phase 2C synthetic fixtures through the raw SERP response schema", () => {
    const metadataKeys = [
      "kwOpps",
      "kw_opps",
      "searchIntent",
      "search_intent",
      "contentTypes",
      "content_types",
      "serpFeatures",
      "serp_features",
      "serpFeaturesImpact",
      "serp_features_impact",
      "totalResults",
      "total_results",
    ] as const;

    for (const [scenario, fixture] of Object.entries(PHASE2C_SERP_FIXTURES)) {
      const parsed = mangoolsSerpRawResponseSchema.parse(fixture);
      const raw = fixture as unknown as Record<string, unknown>;
      const parsedRecord = parsed as unknown as Record<string, unknown>;
      expect(parsed.status).toBe("success");
      // Every scenario exercises an actual SERP body.
      expect(parsed.serp ?? parsed.data?.serp).toBeTruthy();

      // Whatever metadata keys a fixture declares at the top level must
      // survive zod parsing with their exact values (nothing stripped).
      for (const key of metadataKeys) {
        if (key in raw) {
          expect(key in parsedRecord).toBe(true);
          expect(parsedRecord[key]).toEqual(raw[key]);
        }
      }

      if (scenario === "missing_metadata") {
        // Metadata keys fully absent at every level stay absent after parsing.
        expect("kwOpps" in parsedRecord).toBe(false);
        expect("totalResults" in parsedRecord).toBe(false);
        expect("kwOpps" in (parsedRecord.serp as object)).toBe(false);
      }
      if (scenario === "nested") {
        // Nested-only metadata: absent at the top level, present inside serp.
        expect("kwOpps" in parsedRecord).toBe(false);
        expect("kwOpps" in (parsedRecord.serp as object)).toBe(true);
        expect("totalResults" in (parsedRecord.serp as object)).toBe(true);
      }
    }
  });

  it("retains explicit top-level metadata keys (including explicit nulls) after parsing", () => {
    const parsed = mangoolsSerpRawResponseSchema.parse(
      PHASE2C_NULL_METADATA_FIXTURE,
    );
    expect("kwOpps" in parsed).toBe(true);
    expect("searchIntent" in parsed).toBe(true);
    expect("serpFeatures" in parsed).toBe(true);
    expect(parsed.kwOpps).toBeNull();
    expect(parsed.rkID).toBeNull();
  });

  it("accepts totalResults as unknown shape in raw serp data (validated downstream by the parser)", () => {
    const parsed = mangoolsSerpRawResponseSchema.parse(
      PHASE2C_UNKNOWN_SHAPE_METADATA_FIXTURE,
    );
    expect(parsed.totalResults).toBe("many");
    expect(parsed.serpFeatures).toBe(42);
    expect(parsed.kwOpps).toBe(99);
  });

  it("accepts rkId and serpMetadataStatus on mangoolsKdCalculationResultSchema", () => {
    const client = new MangoolsClient({ apiKey: "schema-test-key" });
    const parsed = client.parseSerpResponse(
      PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
      "التسوق الإلكتروني العربي",
      2818,
      "ar",
      "desktop",
    );

    const validated = mangoolsKdCalculationResultSchema.parse(parsed);
    expect(validated.rkId).toBe("rk_phase2c_toplevel_01");
    expect(validated.serpMetadataStatus).toEqual(parsed.serpMetadataStatus);
    expect(validated.totalResults).toBe(0);
  });

  it("keeps rkId/serpMetadataStatus optional for legacy Stage A results", () => {
    const validated = mangoolsKdCalculationResultSchema.parse({
      keyword: "إنشاء ملاعب صناعية",
      keywordDifficulty: 18,
      source: "mangools",
      status: "available",
      rankUpdatedAt: 1795470925,
      updatedAt: "2026-11-23T21:55:25.000Z",
      platform: "desktop",
      locationCode: 2818,
      languageCode: "ar",
      fromCache: false,
      confidence: "provider_estimate",
      competitorMetrics: [],
    });
    expect(validated.rkId).toBeUndefined();
    expect(validated.serpMetadataStatus).toBeUndefined();
  });

  it("rejects unknown metadata lifecycle values in serpMetadataStatus", () => {
    expect(
      mangoolsSerpMetadataStatusSchema.safeParse({ serpFeatures: "bogus" })
        .success,
    ).toBe(false);
    expect(
      mangoolsSerpMetadataStatusSchema.safeParse({
        searchIntent: "missing",
        serpFeatures: "empty",
        serpFeaturesImpact: "null",
        contentTypes: "unknown_shape",
        kwOpps: "present",
      }).success,
    ).toBe(true);
  });
});
