# Phase KGR-1 — Provider Audit

**Status:** read-only repository audit plus one budgeted live request. No product code, schema, dependency, container, or configuration was modified.

**Question:** can this repository obtain a trustworthy Keyword Golden Ratio (KGR) numerator today, and if not, which provider should be validated next?

**Answer in one line:** no. The integrated Serper path neither documents nor returns a total-result count, and the stored Serper credential was rejected with `403 Unauthorized`. SerpApi documents the exact field KGR needs but has no credential in this environment, so it could not be verified live.

---

## 1. What a KGR implementation actually needs

KGR is a ratio:

```
KGR = allintitle result count / monthly search volume
```

- **Numerator:** Google's estimated total number of results for the exact unquoted query `allintitle:<keyword>`. It is a single integer for the whole index, not a page of results.
- **Denominator:** monthly search volume for the same keyword, in the same market (`gl`) and language (`hl`).
- **Classification contract used by this phase** (unrounded ratio, rounding is display-only):
  - `KGR <= 0.25` with `0 < volume <= 250`: `GOLDEN`
  - `KGR > 0.25 && KGR <= 1.00`: `MODERATE`
  - `KGR > 1.00`: `HIGH_COMPETITION`
  - `volume > 250`: `OUTSIDE_TRADITIONAL_RANGE`
  - missing volume: `MISSING_VOLUME`; zero volume: `ZERO_VOLUME`
  - missing count: `MISSING_ALLINTITLE_COUNT`; invalid count: `INVALID_COUNT`; invalid volume: `INVALID_VOLUME`
  - unreliable or ambiguous provider metadata: `UNVERIFIED_COUNT`

The numerator has hard integrity requirements:

| Requirement                                     | Why it matters                                         |
| ----------------------------------------------- | ------------------------------------------------------ |
| Explicit numeric total returned by the provider | KGR is meaningless if the number is inferred           |
| Count belongs to the `allintitle:` query        | A plain-query total measures a different SERP          |
| Market and language pinned to the project       | Arabic EG and Arabic SA counts are not interchangeable |
| Stable across repeated calls                    | A cached or truncated number silently changes the band |

Explicitly **not** acceptable as the numerator:

- `organic.length` or any page size (the repository always requests 10 results);
- the number of returned titles that happen to contain the keyword;
- a plain-keyword total result count substituted for an `allintitle:` count;
- any value derived from pagination depth.

## 2. Provider inventory in this repository

| Provider                   | Integration                                             | Credential in local DB              | Enabled                               | Can supply an `allintitle` total?                                         |
| -------------------------- | ------------------------------------------------------- | ----------------------------------- | ------------------------------------- | ------------------------------------------------------------------------- |
| Serper                     | `src/server/features/serp/httpProviders.ts` (`/search`) | Yes — organization and project rows | Yes                                   | **No documented field.** Live request rejected `403`.                     |
| SerpApi                    | None                                                    | No                                  | —                                     | **Documented yes** (`search_information.total_results`); unverified live. |
| Mangools                   | `src/server/lib/mangools/client.ts`                     | Yes                                 | Yes                                   | No. It parses a total for the **plain** keyword SERP, not `allintitle`.   |
| SE Ranking                 | `src/server/lib/seranking/*`                            | Yes                                 | Yes                                   | Not evaluated in this phase; out of budget scope.                         |
| DataForSEO                 | `src/server/lib/dataforseo/*`                           | Yes                                 | Disabled (`DATAFORSEO_ENABLED=false`) | Not evaluated; explicitly out of scope.                                   |
| Zenserp                    | `httpProviders.ts` branch                               | Project row without ciphertext      | Disabled                              | Not evaluated.                                                            |
| Google Ads Keyword Planner | `src/server/features/google-ads/*`                      | Yes                                 | Disabled                              | Volume only, no result count.                                             |

Only two providers are plausible KGR-numerator candidates: the already-integrated Serper, and SerpApi, which is documented to expose the field.

### 2.1 Serper: integrated but structurally unsuitable

**Request shape** (`src/server/features/serp/httpProviders.ts`, export `providerEndpoint`, provider id `serper`):

- `POST https://google.serper.dev/search`.
- Authentication via a request header.
- Body: `q`, `gl`, `hl`, `location`, `num: 10`, `page` (`PAGE_SIZE = 10`).
- `q` is sent verbatim; the repository never rewrites the query, so an `allintitle:` prefix would pass through untouched.

**Response handling** (`httpProviders.ts`):

```ts
const responseSchema = z
  .object({ organic: z.array(organicItemSchema) })
  .passthrough();
```

Only `organic` is modeled. `.passthrough()` means unknown top-level fields survive parsing, but nothing reads them and they are not forwarded into the normalized `SerpSnapshot` (`src/server/features/serp/types.ts`). **Raw provider metadata is discarded at the boundary:** the normalized organic result carries `position`, `title`, `url`, `domain`, `resultType` and `featureRefs` only. There is no `totalResults`, `searchInformation`, or equivalent accessor anywhere in `src/`.

**Documented response surface:** organic results, related searches, People Also Ask, knowledge graph, top stories, images, credits. No total-result count is documented for the search endpoint.

**What the repository already does with totals:** `src/server/lib/mangools/client.ts` resolves a `totalResults` value with an explicit precedence chain (`resolveSerpTotalResultsMetadata`, reading `response.totalResults` / `total_results` then `response.data` then `serp`). That proves the team has a place for a total count, but it is the **plain-SERP** total from Mangools, not an `allintitle` count, and Mangools calls were forbidden in this phase.

### 2.2 SerpApi: documented field, no local credential

- Endpoint: `GET https://serpapi.com/search` with `engine=google`, `q`, `gl`, `hl`.
- The official response includes `search_information.total_results` (documented example: `231000000`). This is the only documented, provider-supplied candidate numerator found in this audit.
- `q` accepts advanced Google operators. The parameter documentation names `inurl:`, `site:` and `intitle:` and says the query accepts "anything that you would use in a regular Google search". It does **not** explicitly enumerate `allintitle:`, so operator support remains an assumption to verify with a live request.
- Account/quota: `GET https://serpapi.com/account.json` is documented as **free of charge and not counted toward the monthly quota**, returning searches left, monthly usage, plan limit, renewal date and hourly throughput.
- Error semantics: `401` invalid key, `403` account lacks permission, `429` hourly throughput exceeded **or** searches exhausted, `500/503` server error; the body carries a human-readable `error` string.
- Plans: Free `$0` / 250 searches per month / 50 per hour; Starter `$25` / 1,000; Developer `$75` / 5,000.
- A 6-keyword pilot therefore fits inside the free tier, and a paid rerun would cost well under one cent per search.

## 3. Phase A — repository architecture (12 items)

Every path below was read during this phase. No file was modified.

### A1. Serper client

- `src/server/features/serp/httpProviders.ts` — `createHttpSerpProvider` / `providerEndpoint`; `PAGE_SIZE = 10`; builds `POST /search` with `gl`, `hl`, `location` and `num`.
- `src/server/lib/serper/credits.ts` — `reserveSerperCredits`, `commitSerperReservation`, `markSerperReservationUncertain`, `releaseSerperReservation`, `enforceSerperRateSpacing`, `buildSerperAccountHash`.
- `src/server/lib/serper/quotaRepository.ts` — durable reservation/usage persistence.

### A2. Serper raw response handling and schemas

- `organicItemSchema` and `responseSchema` in `httpProviders.ts` (shown above). The Zod schema validates `position`, `title`, `link`/`url`, `snippet`/`description` and passes unknown keys through, but **no consumer reads raw metadata**.
- `src/server/features/serp/serpLiveNormalization.ts` converts provider output into the frozen `SerpSnapshot` contract in `src/server/features/serp/types.ts`. The normalized model has no total-result field.
- `src/server/features/serp/retryPolicy.ts` owns retry classification; `src/server/features/serp/circuitBreaker.ts` owns breaker state.
- `src/db/serper.schema.ts` (SQLite) and `src/db/pg/serper.schema.ts` (Postgres) persist reservations, usage events, confirmation tokens and rate slots — **not** SERP payloads or counts.

**Proof that raw metadata is discarded:** the only Serper response schema is `{ organic: ... }`; the normalization layer emits `SerpOrganicResult` without totals; and `keyword_metrics`/`serp_organic_snapshots` have no result-count column (see A7).

### A3. Keyword Research service architecture

- `src/server/features/keywords/services/KeywordResearchService.ts` is a 27-line façade re-exporting `research`, `getSerpAnalysis`, `saveKeywords`, `getSavedKeywords`, `exportSavedKeywords`, tag operations and `refreshSavedKeywordMetrics`.
- `src/server/features/keywords/services/research/research.ts` — `research()` and `recordFirstPartyResearchRows()`; orchestrates provider discovery (`unified-discovery.ts`), market metrics (`market-metrics.ts`), fallback (`fallback-opportunities.ts`) and relevance (`project-relevance.ts`).
- `src/server/features/keywords/services/research/` also holds `serper-discovery.ts`, `serper-serp-features.ts`, `selective-enrichment*.ts`, `refresh-metrics.ts`, `saved-keywords.ts`, `serp.ts`.
- `src/server/features/keywords/repositories/KeywordResearchRepository.ts` — persistence for research rows.

### A4. Keyword Overview and table data contracts

- `src/client/features/keywords/page/KeywordSeedOverview.tsx` — `KeywordSeedOverview` and `SeedCpcRow`; reads `KeywordResearchRow` and renders `formatNumber(row?.searchVolume ?? null)`.
- `src/client/features/keywords/page/KeywordResearchDesktopTable.tsx` — `KeywordResearchDesktopTable`, built with TanStack `createColumnHelper<KeywordResearchRow>()`; columns include selection, keyword, `searchVolume`, difficulty, CPC, competition and intent; `SortHeader` drives sorting.
- `src/types/keywords.ts` — `KeywordResearchRow` (line 147): `keyword`, `searchVolume`, `trend`, `keywordDifficulty`, `cpc`, `competition`, `intent`, `providerIntents`, `attribution`, `cpcCurrencyCode`, `metricAvailability`, `matchType`, `relevanceScore`, `relevanceTier`, `isWeaklyRelated`, `difficultySources`, `selectedDifficultySource`, `metricSources`, `mangoolsDifficulty`.
- `KeywordResearchAttribution` (line 49): `source`, `keyword`, `observedAt`, `cacheStatus: "hit" | "miss" | "stored"`, `confidence`. `KeywordOpportunitySource` includes `mangools`, `serper`, `seranking`, `google_ads*`, `dataforseo`, `gsc`, `internal`.

### A5. Mangools search volume fields

- `src/db/mangools.schema.ts` — `mangoolsAccountRateSlots`, `mangoolsQuotaReservations`, `mangoolsUsageEvents`, `mangoolsConfirmationTokens`. These are quota/binding ledgers, **not** a volume cache.
- `src/server/lib/mangools/client.ts` — maps `k.sv ?? k.svn ?? k.volume` and `item.sv ?? item.volume` into `searchVolume` (lines ~995, ~1089, ~1137); `resolveSerpTotalResultsMetadata` parses plain-SERP `totalResults` (~1499).
- `src/server/lib/mangools/cache.ts` — `MangoolsCacheService`, `sanitizeSerpProviderPayload`, `computeEvidenceIntegrityHash`, evidence expiry helpers.
- Mangools results are persisted into `keyword_metrics`, so `keyword_metrics` is the join point for volume.

### A6. SE Ranking search volume fields

- `src/server/lib/seranking/types.ts` — `volume: number` / `volume: number | null` on keyword suggestion/export items.
- `src/server/lib/seranking/schemas.ts` — `optionalKeywordMetric` and `volume: z.coerce.number().nullable().optional().default(null)`; monthly history is built from `{ date, volume }`.
- `src/server/lib/seranking/keywords.ts` — `extractKeywordDiscoveryPayload`, `extractUpstreamTotal` (a response `total`, not an allintitle count), `getKeywordDiscoveryMeta`.
- `src/server/lib/seranking/index.ts` re-exports `credits`, `rateLimiter`, `billing-reconciliation`, `durable-credit-ledger`, `keywords`, `domains`, `backlinks`.

### A7. Local keyword metrics caches (SQLite/D1 + Postgres parity)

- `src/db/app.schema.ts` — `savedKeywords` (project, keyword, location, language) and `keywordMetrics` (`keyword_metrics`): `id`, `projectId`, `keyword`, `locationCode`, `languageCode`, `searchVolume`, `cpc`, `competition`, `keywordDifficulty`, `intent`, `monthlySearches`, `fetchedAt`. Unique on `(projectId, keyword, locationCode, languageCode)`.
- `src/db/pg/app.schema.ts` — `keywordMetrics` (`pgTable("keyword_metrics", …)`, line 175) mirrors the SQLite shape for Postgres parity.
- `src/db/schema.ts` — provider-aware barrel selecting SQLite or Postgres schemas via `getDatabaseProvider()`.
- `src/db/d1/schema.ts` — re-exports `../app.schema` etc. so the D1 client always binds SQLite tables, and `src/db/pg/schema.ts` is the Postgres barrel.
- `src/db/mangools.schema.ts` and `src/db/serper.schema.ts` (+ `src/db/pg/mangools.schema.ts`, `src/db/pg/serper.schema.ts`) are quota ledgers only.
- **No table has a total-result-count column.** `keyword_metrics` has no volume-provenance column; provenance lives on `KeywordResearchRow.attribution`.

### A8. R2 and KV cache layers

- `src/server/lib/r2-cache.ts` — `CACHE_TTL.researchResult = 86400`, `CACHE_PREFIX = "dataforseo-cache/"`, `buildCacheKey` (SHA-256 of sorted params), `getCached`, `getStaleCached`, `setCached`, `putCachedIfMatch`, `getCachedWithEtag`, `deleteCached`, `hasR2Binding`.
- Local R2 inventory: 406 objects across `dataforseo-cache/*`, `site-audit/*`, `intelligence-runs/*`; no keyword-volume cache family and no allintitle count.
- Local KV namespace holds no keyword-volume cache.

### A9. Provider settings and credential management

- `src/server/features/settings/services/SerpProviderSettingsService.ts` — `resolveEffectiveSerpProviderConfig`, `getSerpProviderSettingsView`, `saveSerpProviderSettings`, `removeSerpProviderSettings`, `DEFAULT_SERP_PRIORITIES`; states "Serper.dev does not expose a live balance endpoint; track local usage caps below."
- `src/server/features/settings/serpProviderCrypto.ts` — key domain `:serp-${provider}-credentials-v1` (so Serper ciphertext uses `:serp-serper-credentials-v1`).
- `src/server/features/ai/credentialCrypto.ts` — `resolveCredentialEncryptionKey` (explicit `AI_CREDENTIALS_ENCRYPTION_KEY`, else `BETTER_AUTH_SECRET`, domain `:ai-credentials-v1`); `encryptCredentialMap` / `decryptCredentialMap` using `better-auth/crypto` `symmetricEncrypt`/`symmetricDecrypt`.
- `src/server/features/settings/dataforseoCrypto.ts` and `serankingCrypto.ts` follow the same domain-separation pattern.
- Local state: Serper has organization-level and project-level rows, both enabled; the project ciphertext decrypts. SerpApi has 0 rows and 0 env vars.

### A10. Quota accounting, request guards, rate limiters, retry policies

- `src/server/lib/serper/types.ts` — `DEFAULT_SERPER_CREDIT_SETTINGS`: daily 50, monthly 500, 1 unit/action, 24 h TTL.
- `src/server/lib/serper/credits.ts` + `quotaRepository.ts` — reserve → commit / uncertain → release; durable per-account and per-org counters; `enforceSerperRateSpacing`.
- `src/server/features/serp/retryPolicy.ts` — `RETRYABLE_CODES` (network/timeout, 408/429/5xx, transient malformed) vs `NON_RETRYABLE_CODES` (auth, quota, paused account, unsupported config).
- `src/server/features/serp/circuitBreaker.ts` — provider breaker.
- `src/server/features/serp/providerResolver.ts` + `resolverCore.ts` — provider order, `DEFAULT_SERP_PRIORITIES` (serper = 2).
- `src/server/lib/mangools/quotaRepository.ts` and `src/server/lib/seranking/rateLimiter.ts` / `durable-credit-ledger.ts` mirror the same accounting.

### A11. SAM keyword intelligence tools and cached data access

- `src/server/features/sam/` — `SamChatAgent.ts`, `samChatTools.ts`, `samActionTools.ts`, `samKeywordResearchBounding.ts` (`SAM_KEYWORD_RESEARCH_AGENT_ROW_LIMIT = 25`, `boundAgentKeywordResearchOutput`), `samGuardedToolExecute.ts`, `samGenerationPolicy.ts`.
- `src/server/mcp/tools/get-serper-cached-keywords.ts` — `get_serper_cached_keywords`, read-only 0-credit inspector over cached Serper autocomplete / related searches / PAA / KD evidence; never initiates live paid requests.
- `src/server/mcp/tools/get-mangools-cached-intelligence.ts` — `get_mangools_cached_intelligence`, uses `MangoolsCacheService` and `analyzeCachedKeywordCompetition`; cache-only.
- `src/server/mcp/tools/research-keywords.ts`, `list-saved-keywords.ts`, `save-keywords.ts`, `get-serp-results.ts`, `get-domain-keyword-suggestions.ts`.

### A12. Exports, Arabic RTL and localization

- `src/client/features/keywords/state/keywordControllerActions.ts` — `KEYWORD_RESEARCH_HEADERS`, `keywordResearchExportRow`, `useSaveAndExportActions`, `downloadKeywordResearchCsv` (`keyword-research.csv`, uses `@/client/lib/csv` `buildCsv`/`downloadCsv`).
- `src/server/features/keywords/services/research/saved-keywords.ts` — `exportSavedKeywords`.
- `src/client/features/keywords/page/KeywordResearchDesktopResults.tsx` / `KeywordResearchMobileResults.tsx` — export entry points.
- `src/shared/keyword-relevance.ts` — `normalizeArabicKeyword`, `keywordOpportunityKey`, Arabic diacritic and alef-variant folding.
- `src/server/features/keywords/services/research/project-relevance-lexicon.ts` — Arabic `COMMERCIAL_MODIFIERS` / `TRANSACTIONAL_MODIFIERS` (e.g. `شركة`, `تكلفة`, `انشاء` / `إنشاء`, `تركيب`).
- RTL: `dir="rtl"` / bidi handling appears in `src/client/features/keywords/components/SerperBulkActionsBar.tsx`, `SerperKeywordsTable.test.tsx`, `CalculateKdModal.test.tsx`, `src/client/components/chat/samBidiMessages.test.tsx`, `src/shared/reports.ts`.

## 4. Cached volume reality (Phase C, read-only, exact pilot keywords)

`keyword_metrics` has no volume-provenance column; provenance lives on `KeywordResearchRow.attribution` at write time. The probe scanned `keyword_metrics`, `saved_keywords`, `rank_tracking_keywords`, `serp_organic_snapshots`, the `mangools_*` / `se_ranking_*` ledgers, all 406 local R2 objects, and the KV namespace. Exact match and normalized/Alef-variant match are reported separately.

| #   | Market | Keyword                              | Language | Search volume | Volume source | Volume timestamp | Cache freshness | KGR eligibility |
| --- | ------ | ------------------------------------ | -------- | ------------- | ------------- | ---------------- | --------------- | --------------- |
| 1   | EG     | إنشاء ملاعب صناعية                   | ar       | null          | null          | null             | MISSING         | NOT_ELIGIBLE    |
| 2   | EG     | شركة إنشاء ملاعب صناعية              | ar       | null          | null          | null             | MISSING         | NOT_ELIGIBLE    |
| 3   | EG     | تكلفة إنشاء ملعب خماسي               | ar       | null          | null          | null             | MISSING         | NOT_ELIGIBLE    |
| 4   | SA     | شركة إنشاء ملاعب عشب صناعي في الرياض | ar       | null          | null          | null             | MISSING         | NOT_ELIGIBLE    |
| 5   | SA     | تكلفة إنشاء ملعب كرة قدم في السعودية | ar       | null          | null          | null             | MISSING         | NOT_ELIGIBLE    |
| 6   | SA     | تركيب عشب صناعي للملاعب في جدة       | ar       | null          | null          | null             | MISSING         | NOT_ELIGIBLE    |

Match detail (exact vs variant):

- **#2** has one normalized/Alef-variant row only: `rank_tracking_keywords` holds `شركة انشاء ملاعب صناعية` (Alef without hamza) with `search_volume = null`. No exact row.
- **#5** has two R2 observations of the normalized variant `تكلفة انشاء ملعب كرة قدم في السعودية` with `search_volume = 10`, but both are stamped `location_code = 2818` (Egypt), not the requested Saudi `2682`. The volume is therefore **wrong-market** and is not usable as the Saudi denominator.
- **#1, #3, #4, #6** have no exact and no variant volume anywhere.

Implication: even with a perfect numerator provider, the Saudi leg of a KGR feature currently has **no valid denominator**. A KGR rollout must source volume for SA (and re-validate EG volume) rather than assuming `keyword_metrics` is complete.

## 5. Where a KGR feature would sit

- Entry point: `KeywordResearchService` (`src/server/features/keywords/services/KeywordResearchService.ts`), which re-exports the `research` service.
- Research rows are typed as `KeywordResearchRow` with a `KeywordResearchAttribution.source` union that already includes `serper` and `seranking`.
- `keyword_metrics` stores volume, CPC, competition, difficulty, intent and monthly history, but not a result count. A KGR feature would need its own numerator storage (or a dedicated column/table), plus a provenance marker so an `allintitle` count is never confused with a Mangools plain-SERP total.
- Serper's reservation/usage-event pattern is the right billing model to reuse if a new provider is added: reserve before the call, commit observed units after, keep an uncertain state for transport failures.

## 6. Phase B — provider documentation review

| Topic                | Serper                                  | SerpApi                                                                                 |
| -------------------- | --------------------------------------- | --------------------------------------------------------------------------------------- |
| Search endpoint      | `POST https://google.serper.dev/search` | `GET https://serpapi.com/search`                                                        |
| Total result field   | None documented                         | `search_information.total_results` (example `231000000`)                                |
| Account/quota check  | No live balance endpoint                | `GET https://serpapi.com/account.json`, free and not counted toward quota               |
| Operator passthrough | `q` sent verbatim                       | Docs say "anything you would use in a regular Google search"; `allintitle:` unconfirmed |
| Auth failures        | `401`/`403`                             | `401` invalid key, `403` permission                                                     |
| Rate/quota failures  | `429`; explicit quota/credit text       | `429` hourly throughput or searches exhausted                                           |
| Server failures      | `5xx`                                   | `500`/`503`                                                                             |
| Free allowance       | 2,500 free queries (documented)         | 250 searches/month, 50/hour                                                             |
| Paid pricing         | `$50` / 50k credits                     | Starter `$25` / 1,000; Developer `$75` / 5,000                                          |
| Caching              | No provider-side caching                | Not documented                                                                          |

Documented sources: Serper homepage/pricing/FAQ and the Serper search API docs; SerpApi `search-api`, `account-api`, `pricing`, `error-codes` and `advanced-query-parameters` pages. These are **documented behavior**, not live observations; the only live observation in this phase is the Serper `403` in `fixtures/serper-403-d1.json`.

## 7. Unknowns and risks

1. **Serper credential state is unresolved.** The project-scoped ciphertext decrypts, but the provider answered `403 Unauthorized`. This audit did not try the organization-scoped credential because the protocol requires a hard stop on 403.
2. **Serper may never expose the numerator.** Even a valid key does not fix the absence of a documented total-count field; a live successful response would have to be inspected before assuming one exists.
3. **`allintitle:` support on SerpApi is unverified.** Documented operator passthrough makes it likely, not proven.
4. **Google count volatility.** Total estimates fluctuate; a KGR feature must store the observation timestamp and treat the band as a snapshot, not a permanent label.
5. **Arabic normalisation.** The repository deliberately preserves Arabic letter variants; the numerator must be measured for the same spelling that produced the volume, otherwise the ratio mixes two different keywords.
6. **Wrong-market cache trap.** The one Saudi pilot keyword with a cached volume is stamped with Egypt's `location_code = 2818`. Using it would silently compute an Egyptian ratio for a Saudi keyword.

## 8. Evidence index

| Artifact                              | Contents                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `phase-kgr-1-live-pilot-results.json` | Sanitized request log, credit reconciliation, live table, hard-stop record |
| `fixtures/serper-403-d1.json`         | Raw but secret-free 403 response body and request metadata                 |
| `fixtures/kw-volume-preflight.json`   | Exact/variant cache status for the six pilot keywords                      |
| `phase-kgr-1-provider-comparison.md`  | Twelve-dimension side-by-side scoring                                      |
| `phase-kgr-1-test-results.md`         | Calculator test and hygiene output                                         |
| `phase-kgr-1-recommendation.md`       | Verdict, unblock checklist and KGR-2 design proposal                       |
