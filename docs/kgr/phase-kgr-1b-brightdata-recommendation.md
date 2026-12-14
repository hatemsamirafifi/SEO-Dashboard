# Phase KGR-1B — Bright Data SERP API Recommendation

## Provider Verdict

`GO — Bright Data`

_(6 of 6 original pilot keywords — 3/3 in Egypt and 3/3 in Saudi Arabia — returned HTTP `200` Full JSON with verified `general.results_cnt`, exact unquoted Arabic `allintitle:` query preservation in both `general.query` and `general.detected_query`, `spelling: null`, exact country/language targeting, desktop `mobile: false`, and `$0` paid expenditure. In the supplemental 3-keyword pilot, 2/3 succeeded and 1/3 returned an empty `0`-byte HTTP `200` body, demonstrating that Phase KGR-2 must treat empty `200` responses as `UNVERIFIED_COUNT` rather than `0`.)_

## End-to-End KGR Readiness Verdict

`READY (Egypt cached candidates) / BLOCKED — Missing volume (6-keyword pilot manifest & Saudi Arabia active-provider volume)`

- **6-keyword pilot manifest:** `BLOCKED — Missing volume` (`0/6` keywords have same-market cached monthly search volume).
- **Egypt (`gl=eg`, `hl=ar`):** `READY` — `2,970` eligible rows (`0 < volume <= 250`) exist in `keyword_metrics`, and end-to-end KGR was demonstrated live on `لاندسكيب` (`75 / 160 = 0.46875` → `MODERATE`) and `شركات لاند سكيب` (`291 / 90 = 3.2333...` → `HIGH_COMPETITION`).
- **Saudi Arabia (`gl=sa`, `hl=ar`):** `BLOCKED — Missing volume` for active providers (`0` rows in `keyword_metrics`; the `3` eligible rows in `rank_tracking_keywords` are `AGING` `2026-11-03` DataForSEO-era entries requiring refresh via Mangools/SE Ranking).

---

## 1. Key Findings from Live Validation

1. **Full JSON (`brd_json=1`, `format: "raw"`) works cleanly for Arabic `allintitle:`:**
   - All 6 original pilot requests + 2 supplemental requests returned structured JSON with `general.results_cnt` distinct from `organic.length` (`56–331` vs `8–10` organic results).
   - `general.query` and `general.detected_query` matched `allintitle:<keyword>` character-for-character across all 8 non-empty responses, with `spelling` absent.
   - Saudi Arabia returned `general.language: "ar-SA"` (not bare `"ar"`), which Phase KGR-2 must accept alongside `"ar"`.
2. **Empty `200` body edge case observed live:**
   - `نجيل صناعي للحوائط` (`supp-eg-3`) returned HTTP `200` with `0` bytes (`""`), proving why `httpStatus === 200` cannot be trusted without validating `general` and `results_cnt` and why empty bodies must resolve to `UNVERIFIED_COUNT` (never `0`).
3. **Security & billing hardening findings for production:**
   - `GET /zone?zone=serp_api1` shows `ips: ["any"]` (`Security: Not secured` in Control Panel) and `usage_limit: { value: 10, unit: "$", bust_action: "notify" }`. Before production rollout, restrict zone IP allowlist (without weakening Bearer auth), enforce a hard spending stop / disable auto-recharge in Control Panel, and rotate the previously chat-exposed API token if not already rotated.
   - `/zone/bw?zone=serp_api1` reporting lags slightly behind real-time requests (`6` reported vs `9` dispatched, including `1` empty `200` response), so Phase KGR-2 must support `PENDING` reconciliation when provider usage sync lags.

---

## 2. Phase KGR-2 Proposal (Design Only — Not Implemented)

> **Hard scope boundary:** Bright Data is approved strictly as a **`KgrCountProvider` for `allintitle:` count retrieval only**. Do **not** enable Bright Data for rank tracking, competitor research, or general-purpose SERP requests.

Every repository path below was verified in Phase KGR-1; proposed new files are marked **(new)**.

1. **`KgrCountProvider` abstraction:** Add `src/server/features/keywords/services/research/kgr/providers/types.ts` **(new)** defining `KgrCountProvider` (`id: "brightdata" | "serpapi"`, `supportsAllintitle`, `fetchAllintitleCount({ keyword, country, language, locationCode })`) returning normalized count, raw query metadata (`query`, `detectedQuery`, `spelling`, `countryCode`, `language`), HTTP status, and confidence.
2. **Bright Data Full JSON adapter:** Add `src/server/features/keywords/services/research/kgr/providers/brightDataCountProvider.ts` **(new)** calling `POST https://ub.api.brightdata.com/request` with `zone`, `url` (`q=allintitle:${keyword}` first, `gl`, `hl=ar`, `brd_json=1`), `format: "raw"`, strict TLS, concurrency 1, accepting `ar` / `ar-*`, rejecting empty `200` bodies as `UNVERIFIED_COUNT`, and reusing `src/server/features/serp/retryPolicy.ts` & `src/server/features/serp/circuitBreaker.ts` (0 retries on auth/quota/query mismatch).
3. **KGR calculation engine:** Promote `scratch/kgr-phase-1b/brightdata-kgr-adapter.ts` + `scratch/kgr-phase-1/kgr-calculator.ts` into `src/shared/kgr.ts` **(new)** and `src/server/features/keywords/services/research/kgr.ts` **(new)**, wired through `src/server/features/keywords/services/KeywordResearchService.ts`. Classify on unrounded ratio (`<= 0.25` `GOLDEN`, `<= 1.00` `MODERATE`, `> 1.00` `HIGH_COMPETITION`), enforce `volume <= 250`, and never coerce missing counts or `is_empty` to `0`.
4. **Local cache with 30-day default TTL:** Reuse `buildCacheKey`, `getCached`, `getStaleCached`, and `setCached` in `src/server/lib/r2-cache.ts` with prefix `kgr-cache/` and `CACHE_TTL.kgrCount = 2_592_000` (30 days = `30 * 86400`), keyed by `{ provider, keywordNormalized: normalizeArabicKeyword(keyword), queryText, locationCode, languageCode }`.
5. **Manual refresh:** Expose an explicit `forceRefresh` action on single-keyword and batch KGR endpoints so users bypass the 30-day cache only on deliberate click with confirmation.
6. **Account-aware credit ledger:** Mirror `src/server/lib/serper/credits.ts` and `src/db/serper.schema.ts` / `src/db/pg/serper.schema.ts` in `src/server/lib/brightdata/credits.ts` **(new)** + `brightdata.schema.ts` **(new)** (`brightdata_account_rate_slots`, `brightdata_quota_reservations`, `brightdata_usage_events`, `brightdata_confirmation_tokens`) using `reserve -> commit / uncertain -> release` and periodic `/customer/balance` + `/zone/bw` reconciliation (supporting `PENDING` state for reporting lag).
7. **Daily and monthly usage budgets:** Enforce configurable per-account/per-org daily and monthly caps inside Bright Data's 5,000 shared monthly free pool (e.g. conservative defaults `50/day`, `500/month`) so app budgets block spend independently of Bright Data's `bust_action: "notify"` usage limit.
8. **Encrypted provider settings:** Extend `src/server/features/settings/services/SerpProviderSettingsService.ts` (isolated from general SERP priority routing) and encrypt `{ apiKey, zone }` via `src/server/features/settings/serpProviderCrypto.ts` (`:serp-brightdata-credentials-v1`, AES-GCM via `better-auth/crypto`).
9. **On-demand single and batch enrichment:** Add single-row KGR calculation action and extend `src/client/features/keywords/components/BulkEnrichmentPanel.tsx` + `src/server/features/keywords/services/research/selective-enrichment.ts` with confirmation-token-gated batch KGR enrichment (concurrency 1, pre-run budget preview, hard batch cap).
10. **Keyword Overview KGR card:** Add `src/client/features/keywords/components/KgrOverviewCard.tsx` **(new)** mounted in `src/client/features/keywords/page/KeywordSeedOverview.tsx`, displaying KGR band, 2-dp display ratio, raw count, volume, provider, observation timestamp, and `OUTSIDE_TRADITIONAL_RANGE` / unavailable explanations.
11. **Desktop and mobile KGR columns:** Add nullable `kgr`, `kgrStatus`, `kgrCount`, `kgrProvider`, `kgrObservedAt`, `kgrConfidence` fields to `KeywordResearchRow` in `src/types/keywords.ts`, and render sortable `KGR` columns in `src/client/features/keywords/page/KeywordResearchDesktopTable.tsx` and `src/client/features/keywords/page/KeywordResearchMobileResults.tsx`.
12. **Golden Keywords filter:** Extend `src/client/features/keywords/hooks/useKeywordFiltering.ts` and `src/server/features/keywords/services/research/selection.ts` with a KGR filter (`GOLDEN`, `MODERATE`, `HIGH_COMPETITION`, `OUTSIDE_TRADITIONAL_RANGE`, `UNAVAILABLE`) and sorting via `getNextSortParams` in `src/client/features/keywords/state/keywordControllerActions.ts`.
13. **Arabic RTL and localization:** Use `normalizeArabicKeyword` (`src/shared/keyword-relevance.ts`) only for cache identity/dedup while sending exact unquoted `allintitle:${originalKeyword}` upstream; render Arabic cells with `dir="rtl"` and bidi isolation around numeric ratios/Latin badges following `src/client/features/keywords/components/SerperBulkActionsBar.tsx` and `src/client/features/keywords/components/SerperKeywordsTable.test.tsx`.
14. **CSV/Excel exports:** Extend `KEYWORD_RESEARCH_HEADERS` and `keywordResearchExportRow` in `src/client/features/keywords/state/keywordControllerActions.ts` (`downloadKeywordResearchCsv`) and `exportSavedKeywords` in `src/server/features/keywords/services/research/saved-keywords.ts` with `KGR`, `Allintitle Count`, `KGR Status`, `KGR Confidence`, `KGR Provider`, and `KGR Observed At`.
15. **SAM cache-only KGR intelligence:** Extend `src/server/mcp/tools/get-serper-cached-keywords.ts` or add a read-only `get-kgr-cached-intelligence.ts` **(new)** reading only persisted `kgr_observations` (`src/db/app.schema.ts` + `src/db/pg/app.schema.ts`, paired Drizzle migrations) and `kgr-cache/` R2 entries, bounded by `SAM_KEYWORD_RESEARCH_AGENT_ROW_LIMIT` in `src/server/features/sam/samKeywordResearchBounding.ts`. SAM must never trigger live Bright Data calls.
16. **Explicit unavailable states:** Render clear UI/export states for `MISSING_VOLUME`, `ZERO_VOLUME`, `INVALID_VOLUME`, `MISSING_ALLINTITLE_COUNT`, `INVALID_COUNT`, `UNVERIFIED_COUNT`, `QUERY_MISMATCH`, `MARKET_MISMATCH`, and `OUTSIDE_TRADITIONAL_RANGE` — never substituting `0`, `organic.length`, or cross-market volumes, and retaining prior stale observations on transient failures.
17. **Data provenance and confidence:** Store `provider`, `countFieldPath` (`general.results_cnt`), `queryText`, `detectedQuery`, `locationCode`, `languageCode`, `observedAt`, `ttlSeconds`, and `confidence` (`MEDIUM` when single-provider verified; `LOW`/`UNAVAILABLE` blocked from production KGR scoring) in normalized `kgr_observations` rows (SQLite/D1 + Postgres parity via `src/db/schema.ts`).
