/* eslint-disable max-lines, eslint/max-lines */
import type {
  MangoolsLimitsRawResponse,
  MangoolsSerpRawResponse,
} from "../types";

export const FIXTURE_PROVENANCE = {
  VERIFIED_EGYPT_DESKTOP_FIXTURE: {
    kind: "mixed_live_kd_with_synthetic_serp_items",
    liveCapturedFields: [
      "serp.kw",
      "serp.rank=18",
      "serp.rank_updated_at=1795470925 (2026-11-23T21:55:25Z)",
    ],
    syntheticFields: [
      "serp.results (mocked Arabic example-sports-eg.com rows)",
    ],
  },
  OPENAPI_CONTRACT_FIXTURES: {
    kind: "synthetic_openapi_v3_contract",
    specSource: "mangools/api-spec openapi.json v3",
  },
  OTHER_TEST_FIXTURES: {
    kind: "synthetic_test_fixture",
  },
  /**
   * Phase 2C Part 1 sanitized regression fixtures. Entirely SYNTHETIC — they
   * are shape reconstructions written for parser regressions and are NEVER
   * claimed as real Mangools observations.
   */
  SYNTHETIC_SANITIZED_PHASE2C_FIXTURES: {
    kind: "synthetic_sanitized_phase2c_fixture",
    coverage: [
      "top_level_metadata",
      "nested_metadata",
      "top_level_non_null_override",
      "top_level_explicit_null_override",
      "null_metadata",
      "missing_metadata",
      "unknown_metadata_shapes",
      "non_organic_serp_items",
      "complete_authority_metrics",
      "missing_and_host_root_urls",
    ],
    syntheticDomains: ["shop-alpha.example", "market-beta.example"],
  },
} as const;

/**
 * Mixed fixture containing the live-captured KD scalar (`rank: 18`, `rank_updated_at: 1795470925` =
 * `2026-11-23T21:55:25Z` for "إنشاء ملاعب صناعية" in Egypt/Arabic/Desktop) paired with
 * synthetic SERP competitor rows (`example-sports-eg.com`, etc.).
 */
export const VERIFIED_EGYPT_DESKTOP_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  serp: {
    keyword: "إنشاء ملاعب صناعية",
    kw: "إنشاء ملاعب صناعية",
    location_id: 2818,
    language_id: 1019,
    platform_id: 1,
    rank: 18, // Verified live KD = 18/100
    rank_updated_at: 1795470925,
    results: [
      {
        rank: 1,
        url: "https://example-sports-eg.com/artificial-grass-courts",
        title: "إنشاء ملاعب نجيل صناعي وترتان في مصر بأحدث المعايير",
        domain: "example-sports-eg.com",
        description:
          "شركة رائدة في تجهيز وبناء الملاعب الرياضية بالنجيل الصناعي المعتمد دولياً.",
        da: 32,
        pa: 24,
        cf: 21,
        tf: 18,
        lps: 26,
        ev: 145,
        links: 18,
        fb_shares: 4,
        mId: "serp-eg-1",
      },
      {
        rank: 2,
        url: "https://turf-egypt.com/sports-construction",
        title: "تكلفة إنشاء ملعب خماسي نجيل صناعي في مصر",
        domain: "turf-egypt.com",
        description:
          "دليل أسعار وتكاليف بناء ملاعب كرة القدم الخماسية والنجيل الصناعي والترتان.",
        da: 29,
        pa: 22,
        cf: 19,
        tf: 15,
        lps: 22,
        ev: 110,
        links: 12,
        fb_shares: 2,
        mId: "serp-eg-2",
      },
      {
        rank: 3,
        url: "https://green-court-egypt.org/projects",
        title: "مشاريع تجهيز ملاعب كرة القدم والحدائق بالنجيل الصناعي",
        domain: "green-court-egypt.org",
        description:
          "أفضل مواصفات العشب الصناعي للملاعب الرياضية والنوادي الرياضية.",
        da: 25,
        pa: 19,
        cf: 16,
        tf: 12,
        lps: 18,
        ev: 85,
        links: 9,
        fb_shares: 1,
        mId: "serp-eg-3",
      },
      {
        rank: 4,
        url: "https://sports-flooring.eg/services",
        title: "تنفيذ أرضيات الملاعب والملاعب المتعددة الأغراض",
        domain: "sports-flooring.eg",
        description: "متخصصون في توريد وتركيب النجيل الصناعي لملاعب كرة القدم.",
        da: 21,
        pa: 17,
        cf: 14,
        tf: 10,
        lps: 15,
        ev: 60,
        links: 7,
        fb_shares: 0,
        mId: "serp-eg-4",
      },
      {
        rank: 5,
        url: "https://egy-sports-contracting.net/grass",
        title: "شركات إنشاء ملاعب رياضية في القاهرة والإسكندرية",
        domain: "egy-sports-contracting.net",
        description:
          "عقود تنفيذ وتجهيز الملاعب الرياضية بالضمان والصيانة الدورية.",
        da: 19,
        pa: 15,
        cf: 12,
        tf: 9,
        lps: 13,
        ev: 45,
        links: 5,
        fb_shares: 0,
        mId: "serp-eg-5",
      },
      {
        rank: 6,
        url: "https://playground-builder.eg/costs",
        title: "دراسة جدوى مشروع ملعب خماسي نجيل صناعي",
        domain: "playground-builder.eg",
        description:
          "تفاصيل دراسة الجدوى وتكلفة الإضاءة والشباك والنجيلة الصناعية.",
        da: 18,
        pa: 14,
        cf: 11,
        tf: 8,
        lps: 12,
        ev: 40,
        links: 4,
        fb_shares: 0,
        mId: "serp-eg-6",
      },
      {
        rank: 7,
        url: "https://cairo-turf.com/installation",
        title: "تركيب النجيل الصناعي للملاعب والمسطحات الخضراء",
        domain: "cairo-turf.com",
        description:
          "أجود خامات العشب الصناعي الهولندي والتركي بأفضل أسعار التركيب.",
        da: 16,
        pa: 13,
        cf: 10,
        tf: 7,
        lps: 11,
        ev: 35,
        links: 3,
        fb_shares: 0,
        mId: "serp-eg-7",
      },
      {
        rank: 8,
        url: "https://stadium-tech.eg/artificial-courts",
        title: "تقنيات بناء الملاعب الحديثة بالعشب الصناعي والترتان",
        domain: "stadium-tech.eg",
        description: "مواصفات الفيفا لأرضيات الملاعب الرياضية وعشب كرة القدم.",
        da: 15,
        pa: 12,
        cf: 9,
        tf: 6,
        lps: 10,
        ev: 28,
        links: 2,
        fb_shares: 0,
        mId: "serp-eg-8",
      },
      {
        rank: 9,
        url: "https://modern-fields.eg/gallery",
        title: "معرض صور ملاعب نجيل صناعي منفذة في مصر",
        domain: "modern-fields.eg",
        description:
          "شاهد نماذج لملاعب خماسية وملاعب بادل تم تنفيذها بأعلى جودة.",
        da: 14,
        pa: 11,
        cf: 8,
        tf: 5,
        lps: 9,
        ev: 20,
        links: 2,
        fb_shares: 0,
        mId: "serp-eg-9",
      },
      {
        rank: 10,
        url: "https://sport-equipment-eg.com/turf-supplies",
        title: "مستلزمات إنشاء الملاعب: أعمدة الإنارة والشباك والنجيل",
        domain: "sport-equipment-eg.com",
        description:
          "توريد كافة مستلزمات الملاعب الرياضية بأسعار الجملة في مصر.",
        da: 13,
        pa: 10,
        cf: 7,
        tf: 5,
        lps: 8,
        ev: 15,
        links: 1,
        fb_shares: 0,
        mId: "serp-eg-10",
      },
    ],
  },
};

/**
 * Fixture with KD = 0 (valid zero difficulty score)
 */
export const ZERO_KD_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  serp: {
    keyword: "ملاعب نجيل سهلة المنافسة",
    location_id: 2818,
    language_id: 1019,
    platform_id: 1,
    rank: 0, // Numeric zero is valid!
    rank_updated_at: 1795470000,
    results: [
      {
        rank: 1,
        url: "https://example.com/court",
        title: "ملعب نجيل",
        domain: "example.com",
        description: "وصف",
        da: 10,
        pa: 8,
        cf: 5,
        tf: 4,
        lps: 6,
        ev: 10,
        links: 1,
        fb_shares: 0,
      },
    ],
  },
};

/**
 * Fixture with missing/null KD score (provider reports no KD)
 */
export const NULL_KD_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  serp: {
    keyword: "كلمة بدون صعوبة",
    location_id: 2818,
    language_id: 1019,
    platform_id: 1,
    rank: null, // No score available
    rank_updated_at: 1795460000,
    results: [],
  },
};

/**
 * Saudi Arabia desktop fixture (location 2682, platform 1)
 */
export const SAUDI_DESKTOP_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  serp: {
    keyword: "إنشاء ملاعب بادل الرياض",
    location_id: 2682,
    language_id: 1019,
    platform_id: 1,
    rank: 24,
    rank_updated_at: 1795470500,
    results: [
      {
        rank: 1,
        url: "https://padel-ksa.com/riyadh",
        title: "بناء ملاعب بادل في الرياض بأحدث المواصفات العالمية",
        domain: "padel-ksa.com",
        description:
          "شركة مقاولات ملاعب رياضية متخصصة في ملاعب البادل والتنس بالسعودية.",
        da: 35,
        pa: 27,
        cf: 24,
        tf: 20,
        lps: 30,
        ev: 200,
        links: 25,
        fb_shares: 10,
      },
    ],
  },
};

/**
 * Saudi Arabia mobile fixture (location 2682, platform 2)
 */
export const SAUDI_MOBILE_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  serp: {
    keyword: "إنشاء ملاعب بادل الرياض",
    location_id: 2682,
    language_id: 1019,
    platform_id: 2, // platform 2 = mobile
    rank: 28, // Different difficulty on mobile
    rank_updated_at: 1795470600,
    results: [
      {
        rank: 1,
        url: "https://m.padel-ksa.com/riyadh",
        title: "بناء ملاعب بادل في الرياض - جوال",
        domain: "padel-ksa.com",
        description:
          "شركة مقاولات ملاعب رياضية متخصصة في ملاعب البادل والتنس بالسعودية.",
        da: 35,
        pa: 27,
        cf: 24,
        tf: 20,
        lps: 30,
        ev: 190,
        links: 25,
        fb_shares: 10,
      },
    ],
  },
};

/**
 * Verified limits snapshot:
 * 99/100 welcome SERP lookups remaining, verified free account plan metadata
 * (`highestPlan`/`platformPlan` + `upgraded_account`) so billing policy can
 * classify the account deterministically.
 */
export const VERIFIED_MANGOOLS_LIMITS_FIXTURE: MangoolsLimitsRawResponse = {
  "reqs-per-short-period": 3,
  highestPlan: "free",
  platformPlan: "free",
  upgraded_account: false,
  api_quota: {
    limit: 100,
    remaining: 99,
    reset: "2026-11-25T00:00:00Z",
  },
  pools: {
    serps: {
      limit: 100,
      remaining: 99,
      reset_in_seconds: 86400,
    },
    "related-keywords": {
      limit: 100,
      remaining: 100,
      reset_in_seconds: 86400,
    },
  },
  permanent_credits: {
    serps: 99,
  },
};

/**
 * Exhausted limits snapshot (0 remaining) for a verified free account.
 */
export const EXHAUSTED_MANGOOLS_LIMITS_FIXTURE: MangoolsLimitsRawResponse = {
  "reqs-per-short-period": 3,
  highestPlan: "free",
  platformPlan: "free",
  upgraded_account: false,
  api_quota: {
    limit: 100,
    remaining: 0,
    reset: "2026-11-25T00:00:00Z",
  },
  pools: {
    serps: {
      limit: 100,
      remaining: 0,
      reset_in_seconds: 86400,
    },
  },
  permanent_credits: {
    serps: 0,
  },
};

/**
 * Valid quota for a free account but WITH the plan metadata missing entirely —
 * billing policy MUST fail closed (cannot classify the account multiplier).
 */
export const MISSING_PLAN_MANGOOLS_LIMITS_FIXTURE: MangoolsLimitsRawResponse = {
  "reqs-per-short-period": 3,
  api_quota: {
    limit: 100,
    remaining: 99,
    reset: "2026-11-25T00:00:00Z",
  },
  pools: {
    serps: {
      limit: 100,
      remaining: 99,
      reset_in_seconds: 86400,
    },
    "related-keywords": {
      limit: 100,
      remaining: 100,
      reset_in_seconds: 86400,
    },
  },
  permanent_credits: {
    serps: 99,
  },
};

/**
 * Verified paid & upgraded account WITH the explicit reduced-billing
 * entitlement: daily lookups and LinkMiner rows bill at 1 unit. The 1x rate
 * is granted ONLY through `verified_reduced_daily_billing` — a paid plan +
 * `upgraded_account` alone keeps the conservative 2x default.
 */
export const VERIFIED_PAID_MANGOOLS_LIMITS_FIXTURE: MangoolsLimitsRawResponse =
  {
    "reqs-per-short-period": 3,
    highestPlan: "professional",
    platformPlan: "professional",
    upgraded_account: true,
    verified_reduced_daily_billing: true,
    permanent_credits: {
      serps: 0,
    },
    resources: {
      serps: { limit: 1200, remaining: 1200, reset: 3600 },
      "related-keywords": { limit: 1200, remaining: 1200, reset: 3600 },
      links: { limit: 50000, remaining: 50000, reset: 3600 },
      "sp-overview": { limit: 1200, remaining: 1200, reset: 3600 },
    },
  };

/**
 * Unauthenticated response (Mangools returns HTTP 200 with 0 limits when key is invalid/missing)
 */
export const UNAUTHENTICATED_MANGOOLS_LIMITS_FIXTURE: MangoolsLimitsRawResponse =
  {
    api_quota: {
      limit: 0,
      remaining: 0,
    },
    pools: {
      serps: {
        limit: 0,
        remaining: 0,
        reset_in_seconds: 0,
      },
    },
  };

// ================= LinkMiner Verified Fixture =================
export const VERIFIED_LINKMINER_LINKS_FIXTURE = {
  status: "success",
  data: {
    target: "example-sports-eg.com",
    total: 35,
    backlinks_count: 42,
    referring_domains_count: 18,
    referring_ips_count: 16,
    citation_flow: 25,
    trust_flow: 20,
    dofollow_ratio: 0.75,
    links: [
      {
        url_from: "https://sports-news-eg.com/top-builders-2026",
        url_to: "https://example-sports-eg.com/artificial-grass-courts",
        anchor: "شركة إنشاء ملاعب رياضية",
        nofollow: false,
        is_new: true,
        is_lost: false,
        da: 38,
        pa: 29,
        cf: 24,
        tf: 21,
        el_count: 12,
        first_seen: "2026-01-15T10:00:00Z",
        last_seen: "2026-11-20T12:00:00Z",
      },
      {
        url_from: "https://cairo-business-dir.net/contractors/sports",
        url_to: "https://example-sports-eg.com/",
        anchor: "example-sports-eg.com",
        nofollow: true,
        is_new: false,
        is_lost: false,
        da: 31,
        pa: 22,
        cf: 19,
        tf: 14,
        el_count: 45,
        first_seen: "2025-05-10T08:00:00Z",
        last_seen: "2026-11-18T09:00:00Z",
      },
      {
        url_from: "https://turf-forum-arabia.com/threads/best-pitch-builders",
        url_to: "https://example-sports-eg.com/portfolio",
        anchor: "مشاهدة سابقة الأعمال",
        nofollow: false,
        is_new: false,
        is_lost: true,
        da: 28,
        pa: 18,
        cf: 16,
        tf: 12,
        el_count: 8,
        first_seen: "2025-09-01T14:00:00Z",
        last_seen: "2026-10-30T16:00:00Z",
      },
    ],
  },
};

// ================= SiteProfiler Verified Fixture =================
export const VERIFIED_SITEPROFILER_OVERVIEW_FIXTURE = {
  status: "success",
  data: {
    domain: "example-sports-eg.com",
    da: 32,
    pa: 24,
    citation_flow: 25,
    trust_flow: 20,
    alexa_rank: 452100,
    backlinks_count: 42,
    referring_domains_count: 18,
    referring_ips_count: 16,
    estimated_monthly_visits: 3400,
    top_content: [
      {
        url: "https://example-sports-eg.com/artificial-grass-courts",
        title: "إنشاء ملاعب نجيل صناعي وترتان في مصر بأحدث المعايير",
        fb_shares: 45,
        referring_domains: 8,
      },
      {
        url: "https://example-sports-eg.com/padel-courts-cost",
        title: "تكلفة إنشاء ملعب بادل في مصر والسعودية 2026",
        fb_shares: 80,
        referring_domains: 6,
      },
    ],
    competitors: [
      {
        domain: "turf-egypt.com",
        similarity: 0.78,
        intersection: 24,
      },
      {
        domain: "sports-flooring.eg",
        similarity: 0.65,
        intersection: 19,
      },
    ],
  },
};

// ================= Competitor Keywords Verified Fixture =================
export const VERIFIED_COMPETITOR_KEYWORDS_FIXTURE = {
  status: "success",
  data: {
    domain: "turf-egypt.com",
    keywords: [
      {
        kw: "تكلفة إنشاء ملعب خماسي نجيل صناعي",
        volume: 1200,
        cpc: 0.45,
        competition: 38,
        rank: 22,
        position: 2,
        url: "https://turf-egypt.com/sports-construction",
        etv: 110,
      },
      {
        kw: "أسعار النجيل الصناعي للملاعب في مصر",
        volume: 2400,
        cpc: 0.6,
        competition: 45,
        rank: 28,
        position: 1,
        url: "https://turf-egypt.com/turf-prices",
        etv: 450,
      },
      {
        kw: "مواصفات أرضيات ملاعب التنس",
        volume: 480,
        cpc: 0.3,
        competition: 20,
        rank: 15,
        position: 4,
        url: "https://turf-egypt.com/tennis-flooring",
        etv: 35,
      },
    ],
  },
};

// ================= Keyword Gap Verified Fixture =================
export const VERIFIED_KEYWORD_GAP_FIXTURE = {
  status: "success",
  data: {
    target_domain: "example-sports-eg.com",
    competitor_domains: ["turf-egypt.com", "sports-flooring.eg"],
    keywords: [
      {
        kw: "أسعار النجيل الصناعي للملاعب في مصر",
        volume: 2400,
        cpc: 0.6,
        competition: 45,
        rank: 28,
        target_position: null, // Project does not rank for this! Opportunity!
        competitor_positions: {
          "turf-egypt.com": 1,
          "sports-flooring.eg": 3,
        },
        opportunity_score: 85,
      },
      {
        kw: "صيانة ملاعب النجيل الصناعي",
        volume: 720,
        cpc: 0.35,
        competition: 25,
        rank: 16,
        target_position: null,
        competitor_positions: {
          "turf-egypt.com": 2,
        },
        opportunity_score: 72,
      },
      {
        kw: "إنشاء ملاعب صناعية",
        volume: 880,
        cpc: 0.5,
        competition: 30,
        rank: 18,
        target_position: 1, // Project already ranks #1
        competitor_positions: {
          "turf-egypt.com": 2,
          "sports-flooring.eg": 4,
        },
        opportunity_score: 40,
      },
    ],
  },
};

/**
 * Official Mangools OpenAPI 3.0.0 contract fixtures (`synthetic_openapi_v3_contract`).
 * Matches the documented schema structure from `mangools/api-spec`.
 */
export const OPENAPI_LIMITS_FREE_FIXTURE: MangoolsLimitsRawResponse = {
  "competitor-keywords-rows": 2000,
  "related-keywords-rows": 700,
  "reqs-per-short-period": 3,
  highestPlan: "free",
  upgraded_account: false,
  permanent_credits: {
    serps: { limit: 100, remaining: 99 },
    "related-keywords": { limit: 100, remaining: 100 },
  },
  resources: {
    serps: { limit: 5, remaining: 5, reset: 7769 },
    "related-keywords": { limit: 5, remaining: 5, reset: 7796 },
    links: { limit: 2000, remaining: 2000, reset: 572091 },
    "sp-overview": { limit: 5, remaining: 5, reset: 14958 },
  },
};

export const OPENAPI_SERP_FIXTURE: MangoolsSerpRawResponse = {
  rkID: "rk_openapi_demo_01",
  serp: {
    kw: "إنشاء ملاعب صناعية",
    location_id: 2818,
    language_id: 1019,
    platform_id: 1,
    rank: 18,
    rank_updated_at: 1795470925,
    results: 1250000,
    items: [
      {
        type: "ORGANIC",
        url: "https://example-sports-eg.com/artificial-grass-courts",
        title: "إنشاء ملاعب نجيل صناعي وترتان في مصر",
        desc: "تنفيذ وتجهيز ملاعب كرة القدم والنجيل الصناعي.",
        domain: "example-sports-eg.com",
        ctr: 0.2837,
        m: {
          moz: { v: { pda: 32, upa: 24 }, ts: 1795470000 },
          majestic: {
            v: {
              CitationFlow: 21,
              TrustFlow: 18,
              ExtBackLinks: 18,
              RefDomains: 7,
              RefIPs: 6,
            },
            ts: 1795470000,
          },
          rank: { v: { r: 26 }, ts: 1795470000 },
          fb: { v: { l: 4 }, ts: 1795470000 },
        },
      },
    ],
  },
};

export const OPENAPI_LINKMINER_FIXTURE = {
  meta: {
    url_type: "RootDomain",
    available_links: 804,
  },
  links: [
    {
      _id: "lm_openapi_1",
      source: "https://egypt-sports-directory.example/contractors/turf",
      target: "https://example-sports-eg.com/",
      anchor: "شركة إنشاء ملاعب رياضية",
      no_follow: false,
      deleted: false,
      source_cf: 34,
      source_tf: 28,
      external_links: 12,
      ls: 42,
      first_seen: "2026-09-01",
      last_seen: "2026-11-20",
    },
  ],
};

export const OPENAPI_SITEPROFILER_OVERVIEW_FIXTURE = {
  urlId: "6be984976f0eedca1741745c5e5290c0",
  domain: "example-sports-eg.com",
  moz: { pda: 32, upa: 24 },
  majestic: {
    Status: "Found",
    CitationFlow: 25,
    TrustFlow: 20,
    RefIPs: 14,
  },
  topRank: 1450000,
  rankDist: [
    {
      lid: 2818,
      visibility: {
        "2026-11": {
          organic: { sum: 1200, traffic: 3400, index: 450 },
        },
      },
    },
  ],
};

export const OPENAPI_COMPETITOR_KEYWORDS_FIXTURE = {
  url_type: "RootDomain",
  location: { _id: 2818, code: "eg", label: "Egypt" },
  totalCount: 2,
  page: 0,
  resultsSize: 1000,
  keywords: [
    {
      _id: "ck_1",
      kw: "تكلفة إنشاء ملعب خماسي نجيل صناعي",
      sv: 1200,
      svn: 1200,
      cpc: 0.45,
      ppc: 35,
      seo: 22,
      position: 2,
      url: "https://turf-egypt.com/5-a-side-cost",
      etv: 310,
    },
  ],
};

export const OPENAPI_GAP_ANALYSIS_FIXTURE = {
  isAllowedPagination: true,
  page: 1,
  resultsSize: 1000,
  mode: "domains",
  results: [
    {
      domain: "turf-egypt.com",
      totalCount: 1,
      keywords: [
        {
          _id: "gap_1",
          kw: "تركيب ترتان ملاعب",
          sv: 1600,
          cpc: 0.6,
          ppc: 40,
          seo: 20,
          position: 1,
        },
      ],
    },
  ],
};

// ================= Phase 2C Synthetic Sanitized Regression Fixtures =================
// All Phase 2C fixtures are SYNTHETIC SANITIZED reconstructions
// (`synthetic_sanitized_phase2c_fixture`) built to lock parser regressions —
// never real Mangools observations. SERP URLs use reserved synthetic domains
// (`shop-alpha.example`, `market-beta.example`).
//
// Scenario 1: metadata keys at the TOP LEVEL (Stage A verified shape), with a
// valid numeric-zero `totalResults` that must survive as 0.
export const PHASE2C_TOP_LEVEL_METADATA_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  rkID: "rk_phase2c_toplevel_01",
  totalResults: 0,
  serpFeatures: ["featured_snippet", "people_also_ask"],
  serpFeaturesImpact: 12.5,
  searchIntent: "commercial investigation",
  contentTypes: ["blog_post", "product_page"],
  kwOpps: [
    { keyword: "أفضل متجر إلكتروني عربي", volume: 120 },
    { keyword: "متجر إلكتروني متكامل", volume: 80 },
  ],
  serp: {
    kw: "التسوق الإلكتروني العربي",
    location_id: 2818,
    language_id: 1019,
    platform_id: 1,
    rank: 34,
    rank_updated_at: 1795471000,
    results: [
      {
        rank: 1,
        type: "ORGANIC",
        url: "https://shop-alpha.example/catalog",
        title: "متجر ألفا الإلكتروني — الدليل الشامل",
        domain: "shop-alpha.example",
        description: "مقارنة المتاجر الإلكترونية العربية وميزاتها الأساسية.",
        da: 40,
        pa: 31,
        cf: 28,
        tf: 22,
        lps: 35,
        links: 40,
        ctr: 0.22,
      },
      {
        rank: 2,
        type: "ORGANIC",
        url: "https://market-beta.example/reviews",
        title: "تقييمات المتاجر الإلكترونية العربية",
        domain: "market-beta.example",
        description: "تقييمات موثقة لمنصات التجارة الإلكترونية العربية.",
        da: 33,
        pa: 27,
        cf: 21,
        tf: 17,
        lps: 29,
        links: 25,
        ctr: 0.16,
      },
    ],
  },
};

// Scenario 2: metadata ONLY nested under `serp.*` (legacy shape). Nested
// `serp.totalResults` (level 3) must win over the numeric `serp.results`
// count (legacy fallback, level 4).
export const PHASE2C_NESTED_METADATA_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  serp: {
    kw: "شراء عشب صناعي",
    location_id: 2818,
    language_id: 1019,
    platform_id: 1,
    rank: 27,
    rank_updated_at: 1795471100,
    totalResults: 250000,
    results: 1300000,
    serpFeatures: ["images"],
    serpFeaturesImpact: { images: 8.5 },
    searchIntent: "transactional",
    contentTypes: ["category_page", "product_page"],
    kwOpps: [{ keyword: "عشب صناعي للملعب", volume: 55 }],
    items: [
      {
        rank: 1,
        type: "ORGANIC",
        url: "https://shop-alpha.example/artificial-grass",
        title: "شراء عشب صناعي بأسعار منافسة",
        domain: "shop-alpha.example",
        desc: "تشكيلة عشب صناعي للملاعب والحدائق المنزلية.",
        da: 38,
        pa: 30,
        cf: 26,
        tf: 21,
        lps: 33,
        links: 60,
      },
    ],
  },
};

// Scenario 3: CONFLICTING metadata — top-level non-null keys override BOTH the
// nested `serp.*` metadata AND the snake_case top-level twins (camelCase wins
// at the same level).
export const PHASE2C_TOP_LEVEL_OVERRIDE_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  rkID: "rk_phase2c_conflict_03",
  totalResults: 777000,
  serpFeatures: ["local_pack"],
  serpFeaturesImpact: { local_pack: 5 },
  searchIntent: "informational",
  contentTypes: ["video"],
  kwOpps: [{ keyword: "top-level opportunity", volume: 10 }],
  total_results: 888000,
  serp_features: ["discussions"],
  serp_features_impact: { discussions: 2 },
  search_intent: "navigational",
  content_types: ["forum"],
  kw_opps: [{ keyword: "snake-level opportunity", volume: 4 }],
  serp: {
    kw: "أدوات البستنة المنزلية",
    location_id: 2818,
    language_id: 1019,
    platform_id: 1,
    rank: 12,
    rank_updated_at: 1795471200,
    // Nested values must LOSE against every top-level key above.
    totalResults: 999000,
    serpFeatures: ["images"],
    serpFeaturesImpact: { images: 9 },
    searchIntent: "transactional",
    contentTypes: ["guide"],
    kwOpps: [{ keyword: "nested opportunity", volume: 2 }],
    results: [
      {
        rank: 1,
        type: "ORGANIC",
        url: "https://shop-alpha.example/garden-tools",
        title: "أدوات البستنة المنزلية الأساسية",
        domain: "shop-alpha.example",
        description: "دليل الشراء وأدوات العناية بالحديقة المنزلية.",
        da: 36,
        pa: 28,
        cf: 23,
        tf: 19,
        lps: 31,
        links: 33,
      },
    ],
  },
};

// Scenario 4: top-level keys EXPLICITLY OVERWRITTEN to null while the nested
// `serp.*` metadata IS non-null — the top-level null must still win.
export const PHASE2C_TOP_LEVEL_NULL_OVERRIDE_FIXTURE: MangoolsSerpRawResponse =
  {
    status: "success",
    rkID: "rk_phase2c_conflict_04",
    totalResults: null,
    serpFeatures: null,
    serpFeaturesImpact: null,
    searchIntent: null,
    contentTypes: null,
    kwOpps: null,
    serp: {
      kw: "متاجر السجاد العربي",
      location_id: 2818,
      language_id: 1019,
      platform_id: 1,
      rank: 45,
      rank_updated_at: 1795471300,
      totalResults: 640000,
      serpFeatures: ["shopping"],
      serpFeaturesImpact: { shopping: 3.5 },
      searchIntent: "transactional",
      contentTypes: ["product_page"],
      kwOpps: [{ keyword: "سجاد عربي مصنوع يدوياً", volume: 70 }],
      results: [
        {
          rank: 1,
          type: "ORGANIC",
          url: "https://market-beta.example/rugs",
          title: "متاجر السجاد العربي الموصى بها",
          domain: "market-beta.example",
          description: "أفضل المتاجر لاقتناء السجاد العربي عبر الإنترنت.",
          da: 30,
          pa: 24,
          cf: 19,
          tf: 15,
          lps: 26,
          links: 18,
        },
      ],
    },
  };

// Scenario 5: metadata keys explicitly NULL at the top level with NO nested
// counterpart — values stay `null` with state "null", never invented.
// `rkID: null` here also pins rkId to null (explicit null, not absent).
export const PHASE2C_NULL_METADATA_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  rkID: null,
  totalResults: null,
  serpFeatures: null,
  serpFeaturesImpact: null,
  searchIntent: null,
  contentTypes: null,
  kwOpps: null,
  serp: {
    kw: "مقارنة أدوات البستنة",
    location_id: 2818,
    language_id: 1019,
    platform_id: 1,
    rank: 22,
    rank_updated_at: 1795471400,
    results: [
      {
        rank: 1,
        type: "ORGANIC",
        url: "https://shop-alpha.example/tool-comparison",
        title: "مقارنة أدوات البستنة المنزلية",
        domain: "shop-alpha.example",
        description: "مقارنة تفصيلية بين أدوات البستنة الأكثر مبيعاً.",
        da: 28,
        pa: 21,
        cf: 16,
        tf: 12,
        lps: 23,
        links: 14,
      },
    ],
  },
};

// Scenario 6: metadata keys COMPLETELY ABSENT at every level — values stay
// `undefined` with state "missing", and `totalResults` falls back to the
// legacy numeric `serp.results` count. `rkID` absent => rkId undefined.
export const PHASE2C_MISSING_METADATA_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  serp: {
    kw: "مجارف حديقة يدوية",
    location_id: 2818,
    language_id: 1019,
    platform_id: 1,
    rank: 39,
    rank_updated_at: 1795471500,
    results: 42000,
    items: [
      {
        rank: 1,
        type: "ORGANIC",
        url: "https://shop-alpha.example/hand-tools",
        title: "مجارف حديقة يدوية بمواصفات الفيفا",
        domain: "shop-alpha.example",
        desc: "تشكيلة مجارف يدوية لضبط الأرضيات وملاعب الهرم.",
        da: 25,
        pa: 19,
        cf: 14,
        tf: 10,
        lps: 20,
        links: 9,
      },
    ],
  },
};

// Scenario 7: metadata keys present but with UNKNOWN SHAPES (scalars of the
// wrong type) — values collapse to `null` with state "unknown_shape" and are
// NEVER coerced into invented structures.
export const PHASE2C_UNKNOWN_SHAPE_METADATA_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  rkID: "rk_phase2c_unknown_shape_07",
  totalResults: "many",
  serpFeatures: 42,
  serpFeaturesImpact: true,
  searchIntent: true,
  contentTypes: "article",
  kwOpps: 99,
  serp: {
    kw: "عقارات تجارية في الرياض",
    location_id: 2682,
    language_id: 1019,
    platform_id: 1,
    rank: 58,
    rank_updated_at: 1795471600,
    results: [
      {
        rank: 1,
        type: "ORGANIC",
        url: "https://market-beta.example/commercial-listings",
        title: "قوائم العقارات التجارية في الرياض",
        domain: "market-beta.example",
        description: "عروض عقارات تجارية جاهزة للاستثمار في الرياض.",
        da: 44,
        pa: 35,
        cf: 30,
        tf: 24,
        lps: 38,
        links: 55,
      },
    ],
  },
};

// Scenario 8: NON-ORGANIC SERP blocks separated from organic results
// (PEOPLE_ALSO_ASK, IMAGES, LOCAL_PACK alongside ORGANIC).
export const PHASE2C_NON_ORGANIC_ITEMS_FIXTURE: MangoolsSerpRawResponse = {
  status: "success",
  rkID: "rk_phase2c_non_organic_08",
  totalResults: 310000,
  serp: {
    kw: "كورفات رياضية",
    location_id: 2818,
    language_id: 1019,
    platform_id: 1,
    rank: 31,
    rank_updated_at: 1795471700,
    items: [
      {
        rank: 1,
        type: "LOCAL_PACK",
        title: "متاجر رياضية بالقاهرة الجديدة",
      },
      {
        rank: 2,
        type: "PEOPLE_ALSO_ASK",
        title: "ما هي أشهر ماركات الكورفات؟",
      },
      {
        rank: 3,
        type: "ORGANIC",
        url: "https://shop-alpha.example/running-shoes",
        title: "أفضل كورفات رياضية للجري الطويل",
        domain: "shop-alpha.example",
        description: "دليل اختيار الكورفات الرياضية المناسبة للجري.",
        da: 27,
        pa: 20,
        cf: 15,
        tf: 11,
        lps: 24,
        links: 11,
      },
      {
        rank: 4,
        type: "IMAGES",
        title: "صور كورفات رياضية",
      },
    ],
  },
};

// Scenario 9: organic results with COMPLETE authority metrics — Moz (pda/upa
// + ts) and Majestic (CitationFlow/TrustFlow/ExtBackLinks/RefDomains/RefIPs
// + ts), LPS via m.rank.v.r, and Facebook share timestamps.
export const PHASE2C_COMPLETE_AUTHORITY_METRICS_FIXTURE: MangoolsSerpRawResponse =
  {
    status: "success",
    rkID: "rk_phase2c_authority_09",
    totalResults: 505000,
    serp: {
      kw: "تصميم ملاعب تنس",
      location_id: 2818,
      language_id: 1019,
      platform_id: 1,
      rank: 41,
      rank_updated_at: 1795471800,
      items: [
        {
          rank: 1,
          type: "ORGANIC",
          url: "https://shop-alpha.example/tennis-court-design",
          title: "تصميم ملاعب تنس احترافية",
          domain: "shop-alpha.example",
          desc: "استوديو متخصص في تصميم وبناء ملاعب التنس الاحترافية.",
          ctr: 0.198,
          topRank: 1,
          m: {
            moz: { v: { pda: 42, upa: 33 }, ts: 1795472000 },
            majestic: {
              v: {
                CitationFlow: 31,
                TrustFlow: 27,
                ExtBackLinks: 260,
                RefDomains: 84,
                RefIPs: 78,
              },
              ts: 1795472100,
            },
            rank: { v: { r: 37 }, ts: 1795472200 },
            fb: { v: { l: 23 }, ts: 1795472300 },
          },
        },
        {
          rank: 2,
          type: "ORGANIC",
          url: "https://market-beta.example/tennis-build-cost",
          title: "تكلفة بناء ملعب تنس كامل",
          domain: "market-beta.example",
          desc: "احسب تكلفة إنشاء ملعب تنس من الفكرة حتى التسليم.",
          ctr: 0.121,
          topRank: 2,
          m: {
            moz: { v: { pda: 29, upa: 22 }, ts: 1795472010 },
            majestic: {
              v: {
                CitationFlow: 18,
                TrustFlow: 12,
                ExtBackLinks: 97,
                RefDomains: 31,
                RefIPs: 29,
              },
              ts: 1795472110,
            },
            rank: { v: { r: 30 }, ts: 1795472210 },
            fb: { v: { l: 5 }, ts: 1795472310 },
          },
        },
      ],
    },
  };

// Scenario 10: organic results with a MISSING URL and REPEATED host-root URLs
// (synthetic domains only) — the mapper must degrade gracefully instead of
// inventing URLs or dropping rows.
export const PHASE2C_MISSING_AND_HOST_ROOT_URLS_FIXTURE: MangoolsSerpRawResponse =
  {
    status: "success",
    rkID: "rk_phase2c_url_edges_10",
    totalResults: 98000,
    serp: {
      kw: "مستلزمات البستنة",
      location_id: 2818,
      language_id: 1019,
      platform_id: 1,
      rank: 36,
      rank_updated_at: 1795471900,
      results: [
        {
          rank: 1,
          type: "ORGANIC",
          url: "https://shop-alpha.example/",
          title: "متجر مستلزمات البستنة",
          domain: "shop-alpha.example",
          description: "تشكيلة مستلزمات البستنة المنزلية بأسعار الجملة.",
          da: 34,
          pa: 26,
          cf: 22,
          tf: 17,
          lps: 30,
          links: 28,
        },
        {
          rank: 2,
          type: "ORGANIC",
          url: "https://shop-alpha.example/",
          title: "أدوات البستنة الأساسية",
          domain: "shop-alpha.example",
          description: "تشكيلة مستلزمات البستنة المنزلية بأسعار الجملة.",
          da: 34,
          pa: 25,
          cf: 22,
          tf: 17,
          lps: 29,
          links: 28,
        },
        {
          rank: 3,
          type: "ORGANIC",
          title: "دليل البستنة المنزلية بدون رابط",
          domain: "market-beta.example",
          description: "دليل زراعي متكامل لموسم الربيع بدون رابط منشور.",
          da: 26,
          pa: 20,
          cf: 15,
          tf: 11,
          lps: 22,
          links: 10,
        },
        {
          rank: 4,
          type: "ORGANIC",
          url: "https://market-beta.example/gardening-guide",
          title: "دليل البستنة المنزلية المفصل",
          domain: "market-beta.example",
          description: "دليل زراعي متكامل لموسم الربيع مع رابط منشور.",
          da: 26,
          pa: 19,
          cf: 14,
          tf: 10,
          lps: 21,
          links: 9,
        },
      ],
    },
  };
