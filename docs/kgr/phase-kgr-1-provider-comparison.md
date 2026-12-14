# Phase KGR-1 — Provider Comparison

The comparison is limited to providers that could plausibly return an `allintitle` total count without violating the phase constraints. Live calls were capped at 12 total; only one was attempted (Serper, `403`).

For clarity, each claim below is labelled as **Documented** (provider docs or repository code), **Assumption** (inferred, not proven), or **Live observation** (observed in this environment). No SerpApi call was made.

## 1. Twelve required dimensions

| #   | Dimension                       | Serper                                                                                                                | SerpApi                                                                                                          | Evidence type           |
| --- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------- |
| 1   | Allintitle query support        | Query is forwarded verbatim, so `allintitle:…` reaches Google; no documented guarantee that the operator is honoured. | `q` accepts advanced Google operators; docs name `inurl:`, `site:`, `intitle:` but not `allintitle:` explicitly. | Documented + Assumption |
| 2   | Total result count availability | **None documented** for `/search`; the repo's response schema reads only `organic`.                                   | **`search_information.total_results`**, numeric, documented with example `231000000`.                            | Documented              |
| 3   | Count field path                | No field path exists. `httpProviders.ts` schema: `{ organic: [...] }` only; raw metadata discarded at normalization.  | `search_information.total_results` (top-level object).                                                           | Documented              |
| 4   | Arabic support                  | `hl=ar` with `gl=eg` or `gl=sa` accepted; query text is forwarded without script rewriting.                           | `hl=ar` with `gl=eg` or `gl=sa` accepted; Google engine.                                                         | Documented              |
| 5   | Egypt coverage                  | `gl=eg`, `location_code=2818` in the project model; `location` passed through.                                        | `gl=eg`; `location` optional.                                                                                    | Documented              |
| 6   | Saudi Arabia coverage           | `gl=sa`, `location_code=2682` in the project model.                                                                   | `gl=sa`.                                                                                                         | Documented              |
| 7   | Query preservation              | `q` is sent verbatim; no rewrite layer in `httpProviders.ts`.                                                         | `q` is passed to Google; unknown rewriting.                                                                      | Documented + Assumption |
| 8   | Zero-result handling            | Unknown: no documented total field, so a zero cannot be distinguished from an absent field.                           | `total_results` is numeric; a genuine `0` is representable.                                                      | Assumption              |
| 9   | Data confidence                 | Low for KGR: no total, no account balance, credential rejected.                                                       | Medium: explicit total; still a Google estimate that fluctuates.                                                 | Mixed                   |
| 10  | Free quota                      | 2,500 one-off queries (credits valid 6 months).                                                                       | 250 searches/month, 50/hour.                                                                                     | Documented              |
| 11  | Billing behavior                | Prepaid credits; `$50` / 50k credits (~`$0.001`/search); repo reserves then commits units, keeps an uncertain state.  | Subscription; Starter `$25` / 1,000; Developer `$75` / 5,000; `account.json` free.                               | Documented              |
| 12  | Integration complexity          | Low: existing client, quota ledger, circuit breaker, retry policy, settings UI.                                       | High: new provider, client, schema mapping, settings, quota accounting, tests.                                   | Documented + Assumption |

## 2. Documented behavior

**Serper**

- `POST https://google.serper.dev/search` with `q`, `gl`, `hl`, `location`, `num`, `page` (`PAGE_SIZE = 10` in `src/server/features/serp/httpProviders.ts`).
- Response sections documented: organic, related searches, People Also Ask, knowledge graph, top stories, images; credits returned per response. **No total-result count** documented.
- Repository code (`httpProviders.ts`) models `organic` only and drops unknown raw metadata during normalization.
- No live balance endpoint. `SerpProviderSettingsService.ts`: _"Serper.dev does not expose a live balance endpoint."_
- Pricing: 2,500 free queries, then `$50` / 50k credits. Provider states it does not cache.
- Errors mapped by `errorCode` in `httpProviders.ts`: 401/403 → `AUTH_FAILED`, 402/quota text → `QUOTA_EXHAUSTED`, 429 → `RATE_LIMITED`, 5xx → `PROVIDER_UNAVAILABLE`.

**SerpApi**

- `GET https://serpapi.com/search` with `engine=google`, `q`, `gl`, `hl`.
- Response includes `search_information.total_results` (numeric, example `231000000`).
- `q` accepts advanced Google operators; the docs name `inurl:`, `site:`, `intitle:` and describe the query as "anything that you would use in a regular Google search".
- `GET https://serpapi.com/account.json` is free and not counted toward the monthly quota; returns searches left, monthly usage, plan limit, renewal date, hourly throughput.
- Errors: `401` invalid key, `403` account permission, `429` hourly throughput or searches exhausted, `500`/`503` server error.
- Plans: Free `$0` / 250 per month / 50 per hour; Starter `$25` / 1,000; Developer `$75` / 5,000.

## 3. Assumptions (not yet proven)

1. SerpApi honours `allintitle:` because it forwards Google advanced operators. The docs do not name the operator.
2. SerpApi's `total_results` for an `allintitle:` query actually narrows versus the plain query. This must be verified with a delta test.
3. Serper would return a usable total in a successful payload even though no field is documented. A successful response would have to be inspected; the schema currently discards it.
4. Both providers preserve Arabic string bytes end-to-end. The repo's own normalization helpers show variant folding is deliberate, so the numerator and denominator must be measured from the same spelling.

## 4. Live observations (this environment)

| Observation               | Serper                                                                    | SerpApi                    |
| ------------------------- | ------------------------------------------------------------------------- | -------------------------- |
| Requests attempted        | 1 (deviated keyword `تكلفة ملعب خماسي`)                                   | 0                          |
| HTTP result               | `403 Unauthorized.`                                                       | —                          |
| Total count returned      | none                                                                      | —                          |
| Billable credits observed | 0                                                                         | 0                          |
| Credential state          | org + project rows enabled; project ciphertext decrypts; provider rejects | 0 setting rows; 0 env vars |
| Hard stop                 | triggered on 403; SA D1 and all D2 suppressed                             | n/a                        |
| Paid spend                | `$0`                                                                      | `$0`                       |

The single Serper request used `تكلفة ملعب خماسي`, which is **not** one of the six specification pilot keywords. The deviation is recorded transparently in `phase-kgr-1-live-pilot-results.json`; it did not produce a count and did not consume credits.

## 5. Weighted fit for KGR

Weights reflect what blocks a KGR feature, not general provider quality. Scores are 0–5.

| Criterion                            |  Weight | Serper | SerpApi | Notes                                            |
| ------------------------------------ | ------: | -----: | ------: | ------------------------------------------------ |
| Documented numeric total-count field |      30 |      0 |       5 | Serper has no field; SerpApi has `total_results` |
| Live-verified in this environment    |      25 |      0 |       0 | 403 on Serper; no SerpApi credential             |
| `allintitle:` support                |      15 |      3 |       3 | Both forward the query; neither proved it live   |
| Free quota covers a 6-keyword pilot  |      10 |      5 |       5 | 2,500 vs 250/month                               |
| Quota/account observability          |      10 |      1 |       5 | Serper has no balance endpoint                   |
| Integration effort                   |      10 |      5 |       2 | Existing client vs new provider                  |
| **Weighted total**                   | **100** | **26** |  **36** | Neither reaches a GO threshold                   |

The scores are diagnostic. The verdict is driven by observed evidence, not by the weighted total.

## 6. Adjacent providers (not validated)

| Provider                   | Why it is not a KGR numerator source in this phase                                                                                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mangools                   | Parses `totalResults` from a **plain** keyword SERP (`src/server/lib/mangools/client.ts`). That is a different query from `allintitle:<keyword>`, so it cannot be the numerator. Live calls were forbidden. |
| SE Ranking                 | Integrated for volume/difficulty; no documented `allintitle` total in the code path. Live calls were forbidden.                                                                                             |
| DataForSEO                 | Disabled in this environment (`DATAFORSEO_ENABLED=false`) and explicitly excluded from the budget.                                                                                                          |
| Zenserp                    | Disabled; project row has no ciphertext.                                                                                                                                                                    |
| Google Ads Keyword Planner | Volume-only. Cannot produce a result count.                                                                                                                                                                 |

## 7. Cost of finishing the validation

| Path                                      |        Requests | Cost                             |
| ----------------------------------------- | --------------: | -------------------------------- |
| SerpApi D1 + D2 on the existing free plan |               6 | $0 (within 250/month)            |
| SerpApi on Starter                        |               6 | ~$0.15                           |
| Serper retry after key repair             | 2 (D1) + 4 (D2) | ~$0.006 if paid credits are used |

The blocker is access, not budget.

## 8. Decision inputs

- Serper fails on **capability** (no documented count field) as well as **access** (403). Even a repaired key would not justify a KGR implementation until a successful response is shown to contain a total count.
- SerpApi passes the **capability** test on documentation and fails only on **access**.
- Mangools looks tempting because the repo already reads a total, but it measures the wrong query. Using it would produce a plausible-looking KGR that is not KGR.
