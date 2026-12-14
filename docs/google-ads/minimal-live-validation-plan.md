# Minimal Future Google Ads Keyword Planner Live-Validation Plan (Phase G)

Status: **OFFLINE SPECIFICATION ONLY — 0 requests executed (`GOOGLE_ADS_ENABLED=false`, SMS has no connected Google Ads account).**

## 1. Prerequisites Before Authorization

All 7 gates evaluated by `src/server/lib/google-ads-planner-readiness.ts` must reach `ready`:

1. Set `GOOGLE_ADS_ENABLED=true` on the target deployment.
2. Configure valid Google OAuth credentials (`GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` or hosted provider).
3. Connect an active, non-test Google Ads customer account to project **SMS** (`367587e1-0c77-4d58-a2f8-7d7a171adfcb`, `sports-ms.com`) in Settings.
4. Enable Google Ads API on the Google Cloud OAuth project and set `GOOGLE_ADS_CLOUD_API_ACCESS_VERIFIED=true`.
5. Confirm Google Ads API access level is **Basic** or **Standard** (never Explorer/Test for real market volumes) in Tools → API Center and set `GOOGLE_ADS_PLANNER_ACCESS_LEVEL=BASIC` (or `STANDARD`).
6. Confirm the connected Google user holds Keyword Planning permissions on the customer (or manager `login-customer-id`) and set `GOOGLE_ADS_PLANNER_PERMISSION_VERIFIED=true`.

## 2. Exact Single-Call Request Specification

- Endpoint: `customers/{customerId}:generateKeywordHistoricalMetrics` (`POST`)
- Request count budget: **1 request total** (no paging, max 10,000 keywords per request).
- Target scope:
  - `geoTargetConstants`: `["geoTargetConstants/2818"]` (Egypt)
  - `language`: `"languageConstants/1019"` (Arabic)
  - `keywordPlanNetwork`: `"GOOGLE_SEARCH"`
  - `historicalMetricsOptions`: `{ includeAverageCpc: true, yearMonthRange: { start: { year: 2025, month: "DECEMBER" }, end: { year: 2026, month: "NOVEMBER" } } }`
- Keywords (exact 4 Arabic phrases):
  1. `إنشاء ملاعب صناعية`
  2. `شركة انشاء ملاعب صناعية`
  3. `انشاء ملعب كرة قدم صناعي`
  4. `ملاعب كرة قدم صغيرة`

Built and validated offline by `buildSmsMinimalGoogleAdsValidationRequest()` in `src/server/lib/google-ads-validation-spec.ts`.

## 3. Verification Criteria & Honesty Guarantees After Running

- Verify one observation + canonical group + variant mappings are stored in `google_ads_planner_observations`, `google_ads_planner_groups`, `google_ads_planner_group_variants`, and `google_ads_planner_group_months`.
- Confirm close-variant grouping (`closeVariants`) marks grouped estimates with `sharedEstimate: true` and `canonicalConcept`, never falsely relabeling grouped volumes as unique per-variant numbers.
- Confirm ad-slot `competition` / `competitionIndex` remain separate from organic Mangools/SE Ranking `keywordDifficulty`.
- Confirm repeat reads inside the Unified Keyword Discovery workflow (`mergeStoredGoogleAdsPlannerMetricsIntoMap`) consume **0** additional requests.
