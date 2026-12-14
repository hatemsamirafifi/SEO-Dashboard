# Phase KGR-1 — Test Results

All checks below were executed after the final edit. Status: **VERIFIED**.

## 1. Calculator test suite

Command:

```
pnpm exec tsx --test scratch/kgr-phase-1/kgr-calculator.test.ts
```

Result:

```
ℹ tests 13
ℹ suites 0
ℹ pass 13
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

The 13 test blocks contain **all 14 required table cases** and **all 11 required edge-case categories**. No test is skipped and no assertion is conditional.

### Required table cases (all 14)

| Input `(count, volume)` | Expected                    |
| ----------------------- | --------------------------- |
| `(0, 100)`              | `0.00` / `GOLDEN`           |
| `(10, 100)`             | `0.10` / `GOLDEN`           |
| `(25, 100)`             | `0.25` / `GOLDEN`           |
| `(26, 100)`             | `0.26` / `MODERATE`         |
| `(100, 100)`            | `1.00` / `MODERATE`         |
| `(101, 100)`            | `1.01` / `HIGH_COMPETITION` |
| `(25, 250)`             | `0.10` / `GOLDEN`           |
| `(25, 251)`             | `OUTSIDE_TRADITIONAL_RANGE` |
| `(null, 100)`           | `MISSING_ALLINTITLE_COUNT`  |
| `(10, null)`            | `MISSING_VOLUME`            |
| `(10, 0)`               | `ZERO_VOLUME`               |
| `(-1, 100)`             | `INVALID_COUNT`             |
| `(1.5, 100)`            | `INVALID_COUNT`             |
| `(1, -100)`             | `INVALID_VOLUME`            |

### Required edge-case categories (all 11)

| #   | Category                           | Covered by                                                              |
| --- | ---------------------------------- | ----------------------------------------------------------------------- |
| 1   | Missing provider metadata          | absent `search_information`, `null` information, organic-only payload   |
| 2   | Explicit zero vs absent            | `total_results: 0` is `OK/0`; `null`/`undefined`/absent is missing      |
| 3   | Malformed count strings            | `"1,234"`, `"about 10"`, `"abc"`, `""` → `INVALID_COUNT`                |
| 4   | `NaN` and `±Infinity`              | count and volume both rejected as invalid                               |
| 5   | Unsafe integers                    | `Number.MAX_SAFE_INTEGER + 1` and its string form rejected              |
| 6   | Country mismatch                   | requested `2818` vs responded `2682` → `UNVERIFIED_COUNT`               |
| 7   | Query rewriting / dropped operator | `allintitle:` missing or replaced by `intitle:` → `UNVERIFIED_COUNT`    |
| 8   | Arabic Unicode preservation        | NFC round-trip, no `U+FFFD`, mutated spelling and corruption rejected   |
| 9   | Cached stale volume                | `STALE`/`MISSING` freshness → `MISSING_VOLUME`; `FRESH` classifies      |
| 10  | Classification before rounding     | `63/248 → MODERATE`, `249/248 → HIGH_COMPETITION`, both display rounded |
| 11  | Provider errors                    | 401/403/429/500/503, malformed JSON, organic-only, unknown status       |

### Deliberate exclusions

- No test asserts that `organic.length` or page size is a valid numerator.
- No test reads the network, the database, or environment variables.
- Every non-band status is returned explicitly; an unknown count is never coerced to `0` or to `GOLDEN`.

## 2. JSON validity

Command: `node -e "JSON.parse(...)"` over every JSON deliverable.

```
ok docs/kgr/phase-kgr-1-live-pilot-results.json
ok docs/kgr/fixtures/kw-volume-preflight.json
ok docs/kgr/fixtures/serper-403-d1.json
```

## 2b. Volume preflight rerun (read-only, 0 network requests)

Command:

```
node scratch/kgr-phase-1/preflight-exact-keywords.mjs
```

The script opens the local D1 database and the local R2 bucket read-only, queries `keyword_metrics`, `saved_keywords`, `rank_tracking_keywords`, `serp_organic_snapshots` and the `mangools_*` / `se_ranking_*` ledgers, scans all 406 local R2 objects, and inspects the KV namespace. It makes no HTTP requests.

Result for the six specification keywords:

```
targets: 6
exactVolumeMatches: 0
variantOnly: 1
variantWrongMarket: 1
absent: 4
r2ObjectsScanned: 406
r2ObjectsUnreadable: 0
r2KeywordObservations: 8
```

No exact denominator exists for any of the six keywords. The one Saudi keyword with a cached volume (`تكلفة إنشاء ملعب كرة قدم في السعودية`) has `search_volume = 10` stamped at Egypt's `location_code = 2818`, so it is wrong-market and unusable.

## 3. Formatting

```
pnpm exec prettier --write docs/kgr/
pnpm exec prettier --check docs/kgr/
```

Result:

```
Checking formatting...
All matched files use Prettier code style!
```

## 4. Credential and identifier scan

Command: recursive case-insensitive scan of `docs/kgr/` and `scratch/kgr-phase-1/` for real key material (`sk-…`), bearer tokens, populated `AI_CREDENTIALS_ENCRYPTION_KEY` assignments, and e-mail addresses.

```
docs/kgr/            no matches
scratch/kgr-phase-1/ no matches
```

A second, broader identifier scan was also run. Its only matches were non-secret strings: the local miniflare database file names (SHA-256-shaped, not credentials), the literal header name `X-API-KEY`, and the JavaScript variable `apiKey`. No key value, ciphertext, account identifier, billing identifier, or e-mail is present.

Additional guarantees:

- The decrypted Serper key exists only in process memory during the probe and was never written to `docs/kgr/`, `scratch/`, or a log file.
- The probe prints only credential presence, scope, and decryptability.
- The 403 fixture contains the provider error body only.
- No account identifier, e-mail, billing identifier, or ciphertext is stored in any deliverable.

## 5. Budget and safety accounting

| Check                                          | Result                                          |
| ---------------------------------------------- | ----------------------------------------------- |
| Serper search requests                         | 1 attempted (deviated keyword, disclosed)       |
| Serper billable successes                      | 0                                               |
| SerpApi search requests                        | 0                                               |
| Total live search requests                     | 1 of 12 allowed                                 |
| Retries                                        | 0                                               |
| Concurrency                                    | 1                                               |
| Provider fallback                              | none                                            |
| Estimated spend                                | $0                                              |
| Hard stop honoured                             | yes — 403 stopped the run before the SA request |
| Mangools / SE Ranking / GSC / DataForSEO calls | 0                                               |
| Schema, migration, container, deploy changes   | 0                                               |

## 6. Working tree

`git status --porcelain` shows `?? docs/kgr/` as the only path added by this phase. The many pre-existing `M` entries and untracked files were present before the phase and were not touched. `scratch/kgr-phase-1/` is ignored by git and therefore does not appear.

## 7. Reproducibility

```
pnpm exec tsx --test scratch/kgr-phase-1/kgr-calculator.test.ts
pnpm exec prettier --check docs/kgr/
node -e "JSON.parse(require('fs').readFileSync('docs/kgr/phase-kgr-1-live-pilot-results.json','utf8'))"
```

The live probe is not reproducible without a valid provider credential, by design.
