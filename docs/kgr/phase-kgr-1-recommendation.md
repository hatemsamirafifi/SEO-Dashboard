# Phase KGR-1 — Recommendation

## Verdict

BLOCKED — Credential or free quota unavailable

## Why this verdict

The GO threshold was **≥ 5 of 6 pilot keywords with a credible total count, at least 2 per market, and no unresolved integrity or billing issue**. The pilot produced **0 of 6 credible counts**:

- **Serper:** the integrated provider exposes no documented total-result field, and the single live request returned `403 Unauthorized` before any payload. The protocol stops on 403, so the Saudi D1 request and all D2 requests were not sent. The one request also used a deviated keyword (`تكلفة ملعب خماسي`), which is disclosed in the pilot JSON.
- **SerpApi:** the only provider with a documented numerator (`search_information.total_results`) has **no credential** in this environment. Phase E therefore recorded `SERPAPI_CREDENTIAL_REQUIRED` and sent zero requests.
- **Spend:** $0. The 403 produced no successful response, and Serper only deducts credits for successful responses.

This is not a `NO-GO` on the concept. SerpApi is a credible candidate. It is blocked on access.

## What must be true to move to GO

1. **Provide a SerpApi credential** through the existing encrypted settings path (`src/server/features/settings/serpProviderCrypto.ts`, key domain `:serp-serpapi-credentials-v1`) or a local environment variable, then rerun the pilot.
2. **Confirm `allintitle:` is honoured** by sending unquoted `allintitle:<keyword>` and checking that `search_information.total_results` changes as the operator narrows the query. A count that equals the plain-query total is a red flag.
3. **Verify 6 of 6 keywords** in the correct markets (`gl=eg` / `gl=sa`, `hl=ar`) and record the count plus the observation timestamp.
4. **Provide a usable denominator.** 0 of 6 pilot keywords have a usable cached volume today: four are absent, one is a normalized variant with `search_volume = null`, and one has only an Egypt-stamped volume (`location_code = 2818`) for a Saudi keyword. A numerator without a same-market denominator cannot produce KGR.
5. **Keep the integrity guardrails.** Reject `organic.length`, page size, title filtering, and wrong-market volumes.

If all five hold, the verdict becomes `GO — SerpApi`. If SerpApi is unavailable but a working Serper key is supplied, the verdict cannot become GO until Serper is shown to return a total count; the documented response does not include one.

## What not to do

- Do **not** implement KGR using `organic.length`, `num: 10`, or the number of returned titles.
- Do **not** repurpose Mangools' plain-SERP `totalResults` as the numerator. It measures a different query and would silently inflate or deflate every band.
- Do **not** treat the cached `keyword_metrics` volume as complete. It is exact-match only, has no provenance column, and has no usable Saudi volume for this pilot.
- Do **not** reuse the Egypt-stamped volume for a Saudi keyword.
- Do **not** retry the rejected Serper credential inside this phase; the hard stop exists to prevent lockout and billing surprises.

## Cost to finish

| Step                     | Requests | Expected cost       |
| ------------------------ | -------: | ------------------- |
| SerpApi D1 (1 EG + 1 SA) |        2 | $0 on the free plan |
| SerpApi D2 (remaining 4) |        4 | $0 on the free plan |
| Total                    |        6 | $0                  |

The entire validation fits inside SerpApi's free 250-search monthly allowance. No paid commitment is required.

## Residual risk

| Risk                          | Impact                                      | Mitigation                                                                     |
| ----------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------ |
| Google total counts fluctuate | Band changes between runs                   | Store observation time; display KGR as a dated snapshot                        |
| `allintitle:` not honoured    | Numerator equals plain total                | Delta test against the plain query before enabling the feature                 |
| Arabic spelling variants      | Volume and count refer to different strings | Measure both from the same normalised keyword                                  |
| Wrong-market volume           | Ratio computed for the wrong country        | Require `location_code` equality between count and volume                      |
| Serper key remains invalid    | Existing SERP features may degrade          | Separate operational issue; surface to the operator, do not fold into KGR work |

---

## Phase KGR-2 Design Proposal

This is a design only. No KGR-2 code, schema, migration, or configuration was written in this phase. Every path below exists in the repository today; new paths are marked **new**.

### 1. KGR calculation service

- Pure calculator in **new** `src/shared/kgr.ts` (same role as `src/shared/keyword-relevance.ts`), exporting `computeKgr`, `classifyKgr`, `readAllintitleCount`, `checkProviderIntegrity`, `evaluateKgrObservation` and `KGR_STATUS`.
- Server orchestration in **new** `src/server/features/keywords/services/research/kgr.ts`: fetch volume, fetch/read the count, evaluate integrity, persist the observation, and return a `KgrResult`.
- Register the functions on the existing façade `src/server/features/keywords/services/KeywordResearchService.ts` (currently re-exports `research`, `getSerpAnalysis`, `saveKeywords`, `getSavedKeywords`, `exportSavedKeywords`, tags and `refreshSavedKeywordMetrics`).
- The calculator is a direct upgrade of the offline implementation verified in `scratch/kgr-phase-1/kgr-calculator.ts`.

### 2. Provider abstraction

- **New** `src/server/features/keywords/services/research/kgr/providers/` with an interface `KgrCountProvider`:
  - `id: "serpapi" | "serper"`
  - `fetchAllintitleCount({ keyword, locationCode, languageCode }): Promise<KgrCountRead>`
  - `supportsAllintitle: boolean`
- **New** `serpapiCountProvider.ts` reads `search_information.total_results` and returns `{ status, countFieldPath: "search_information.total_results" }`.
- **New** `serperCountProvider.ts` is gated: it must not be enabled until a successful live response is shown to contain a total; the existing `src/server/features/serp/httpProviders.ts` schema (`{ organic }`) does not expose one.
- Reuse `src/server/features/serp/retryPolicy.ts` and `circuitBreaker.ts` rather than adding a second retry system.

### 3. Cache key and TTL

- Reuse `src/server/lib/r2-cache.ts`: `buildCacheKey(prefix, params)` (SHA-256 of sorted params), `getCached`, `getStaleCached`, `setCached`.
- Prefix **new** `kgr-cache/`, params `{ provider, keyword, locationCode, languageCode, queryMode: "allintitle" }`.
- Add `CACHE_TTL.kgrCount` to the existing `CACHE_TTL` object (current values: `researchResult: 86400`, `aiModels: 43200`). Recommended `86400` (24 h) so a KGR band is a dated snapshot.
- Cache stores `observedAt`, `provider`, `countFieldPath` and the raw count; reads validate with Zod before use.

### 4. Result provenance and confidence

- **New** `KgrObservation` record parallel to `KeywordResearchAttribution` in `src/types/keywords.ts`:
  - `provider`, `queryText`, `countFieldPath`, `observedAt`, `locationCode`, `languageCode`
  - `confidence: "provider_estimate"`, `status: KgrStatus`, `integrity: "verified" | "unverified"`
  - `cacheStatus: "hit" | "miss" | "stale"`
- The UI must show the provider and observation date next to every KGR value; a value without provenance is not rendered.
- `UNVERIFIED_COUNT` is a first-class outcome, never displayed as `0`.

### 5. Database storage requirements (SQLite/D1 + Postgres parity)

- **New** table `kgr_observations` in `src/db/app.schema.ts` (SQLite) and `src/db/pg/app.schema.ts` (Postgres), mirroring the `keyword_metrics` shape:
  - `id`, `project_id`, `keyword`, `location_code`, `language_code`
  - `allintitle_count`, `query_text`, `provider`, `count_field_path`
  - `status`, `confidence`, `observed_at`, `cache_key`
  - unique `(project_id, keyword, location_code, language_code, provider)`
- Re-export through `src/db/schema.ts` (provider-aware barrel), `src/db/d1/schema.ts` and `src/db/pg/schema.ts`.
- Add paired migrations under `drizzle/` and `drizzle-pg/`; never store a count in JSON on `keyword_metrics`.
- Optional denormalized `kgr`/`kgr_status` columns on `keyword_metrics` are acceptable only if they are derived and versioned; the observation table remains the source of truth.

### 6. Provider settings and budgets

- Extend `src/server/features/settings/services/SerpProviderSettingsService.ts`:
  - add `"serpapi"` to `AdditionalSerpProviderId` (currently `"serper" | "zenserp"`)
  - add a `DEFAULT_SERP_PRIORITIES` entry
  - add the SerpApi account check (`GET https://serpapi.com/account.json`, free) to the settings view
- Credentials use the existing `src/server/features/settings/serpProviderCrypto.ts` domain `:serp-${provider}-credentials-v1`; no new crypto path.
- Budgets: reuse the `reserve → commit / uncertain → release` pattern from `src/server/lib/serper/credits.ts`; add **new** `src/server/lib/serpapi/credits.ts` plus a `serpapi_*` ledger with daily/monthly caps and confirmation tokens, mirroring `src/db/serper.schema.ts`.

### 7. Keyword Overview card

- **New** `src/client/features/keywords/components/KgrOverviewCard.tsx`, mounted from `src/client/features/keywords/page/KeywordSeedOverview.tsx` next to `SeedCpcRow`.
- Shows: band badge (`GOLDEN` / `MODERATE` / `HIGH_COMPETITION` / `OUTSIDE_TRADITIONAL_RANGE`), unrounded ratio to 4 dp, display ratio to 2 dp, allintitle count, volume, provider, observation date.
- For every non-band status it renders an explicit unavailable message instead of a number.

### 8. KGR table column

- Add a `kgr` accessor to `src/client/features/keywords/page/KeywordResearchDesktopTable.tsx` using the existing `keywordColumnHelper` and `SortHeader` (`field="kgr"`), placed next to the `searchVolume` column.
- Add the same cell to `src/client/features/keywords/page/KeywordResearchMobileResults.tsx`.
- Add `kgr`, `kgrStatus`, `kgrObservedAt`, `kgrProvider` to `KeywordResearchRow` in `src/types/keywords.ts` (additive, nullable).

### 9. Filters and sorting

- Extend `src/client/features/keywords/hooks/useKeywordFiltering.ts` with a KGR band filter (`GOLDEN`, `MODERATE`, `HIGH_COMPETITION`, `OUTSIDE_TRADITIONAL_RANGE`, `UNAVAILABLE`).
- Reuse `getNextSortParams` in `src/client/features/keywords/state/keywordControllerActions.ts` for sort direction; add `kgr` to the allowed sort fields.
- Server-side selection and ordering belong in `src/server/features/keywords/services/research/selection.ts` and `research.ts`, keeping behaviour identical between D1 and Postgres.

### 10. On-demand and batch calculation

- **On-demand:** a server function in `src/server/features/keywords/services/research/kgr.ts`, invoked from a row action; one keyword, one provider call, reserve-before-call.
- **Batch:** extend `src/client/features/keywords/components/BulkEnrichmentPanel.tsx` and the `src/server/features/keywords/services/research/selective-enrichment*.ts` pipeline; require an explicit confirmation token (pattern from `serper_confirmation_tokens`) before spending.
- Hard limits: concurrency 1, no retries on auth/quota, per-batch cap, and a visible budget estimate before execution.

### 11. SAM cached intelligence integration

- Add a read-only KGR section to `src/server/mcp/tools/get-serper-cached-keywords.ts` (or a **new** `get-kgr-cached-intelligence.ts` registered alongside `get_mangools-cached-intelligence.ts`), reading only `kgr_observations`; 0 credits, no network.
- Include `kgr` in the bounded agent table from `src/server/features/sam/samKeywordResearchBounding.ts` (`SAM_KEYWORD_RESEARCH_AGENT_ROW_LIMIT = 25`).
- SAM must never trigger a paid count request; it reports cached values and staleness only.

### 12. Arabic RTL support

- Reuse `normalizeArabicKeyword` and `keywordOpportunityKey` from `src/shared/keyword-relevance.ts` for cache identity, while sending the original spelling to the provider.
- Keep the data-table RTL conventions used in `src/client/features/keywords/components/SerperBulkActionsBar.tsx` and `SerperKeywordsTable.test.tsx`; the KGR card and column must set `dir="rtl"` for Arabic values.
- Isolate numbers and latin provider names with bidi isolation so `0.25` and `GOLDEN` render correctly inside Arabic text.

### 13. CSV/Excel export

- Extend `KEYWORD_RESEARCH_HEADERS` and `keywordResearchExportRow` in `src/client/features/keywords/state/keywordControllerActions.ts` with `KGR`, `Allintitle Count`, `KGR Status`, `KGR Provider`, `KGR Observed At`.
- `downloadKeywordResearchCsv` already writes `keyword-research.csv` via `src/client/lib/csv`; no new exporter needed.
- Add the same columns to the server export `exportSavedKeywords` in `src/server/features/keywords/services/research/saved-keywords.ts`.

### 14. Error and unavailable states

| State                                      | UI behavior                                                  |
| ------------------------------------------ | ------------------------------------------------------------ |
| `GOLDEN` / `MODERATE` / `HIGH_COMPETITION` | Band badge + ratio + count + volume + observation date       |
| `OUTSIDE_TRADITIONAL_RANGE`                | Band neutral badge; explain volume > 250                     |
| `MISSING_VOLUME`                           | "Volume unavailable"                                         |
| `ZERO_VOLUME`                              | "No search volume"                                           |
| `MISSING_ALLINTITLE_COUNT`                 | "Count unavailable"                                          |
| `INVALID_COUNT` / `INVALID_VOLUME`         | "Invalid provider value"                                     |
| `UNVERIFIED_COUNT`                         | Provider error text (auth / rate limit / server / malformed) |

- Map HTTP 401/403/429/5xx to `UNVERIFIED_COUNT` using the same categories as `src/server/features/serp/retryPolicy.ts`.
- Never render an absent count as `0`; never render a stale volume as current.
- A failed count request must leave the previous observation intact and flagged `stale`, not deleted.

## Cleanup

The audit only added files under `docs/kgr/`. The probe script, test suite, and raw sanitized outputs live under `scratch/kgr-phase-1/` and can be deleted without touching product code. No schema, dependency, container, or environment change was made.
