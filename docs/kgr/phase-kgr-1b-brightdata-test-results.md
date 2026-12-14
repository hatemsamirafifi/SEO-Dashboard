# Phase KGR-1B — Test Results

All offline tests and verification checks ran after the final edit. Status: **VERIFIED** (`0` live credits consumed by tests).

## 1. Existing Phase KGR-1 Offline Calculator Tests

Command:

```bash
pnpm exec tsx --test scratch/kgr-phase-1/kgr-calculator.test.ts
```

Observed result:

- **13 pass, 0 fail, 0 skipped** (all 14 table cases + boundary checks + 11 edge-case categories).

## 2. Bright Data Adapter & Integrity Tests (19 Scenarios)

Command:

```bash
pnpm exec tsx --test scratch/kgr-phase-1b/brightdata-kgr-adapter.test.ts
```

Observed result:

- **19 pass, 0 fail, 0 skipped** (including `ar-SA` Saudi language tag validation and `input.request_id` redaction added after live Stage 1 observations).

| #   | Scenario                                   | Expected Contract Outcome                                      | Verified |
| --- | ------------------------------------------ | -------------------------------------------------------------- | -------- |
| 1   | Valid Full JSON count (+ `ar-SA` & wrap)   | Unrounded ratio, `GOLDEN`/`HIGH_COMPETITION`, `MEDIUM`         | Pass     |
| 2   | Missing `general` object                   | `UNVERIFIED_COUNT` (`MISSING_GENERAL_OBJECT`)                  | Pass     |
| 3   | Missing `results_cnt`                      | `MISSING_ALLINTITLE_COUNT` (never coerced to 0)                | Pass     |
| 4   | Explicit `0` vs `is_empty: true` alone     | `0` valid with empty SERP; `is_empty` alone null               | Pass     |
| 5   | Negative count                             | `INVALID_COUNT`                                                | Pass     |
| 6   | Fractional count                           | `INVALID_COUNT`                                                | Pass     |
| 7   | Unsafe integer (`MAX_SAFE_INTEGER + 1`)    | `INVALID_COUNT`                                                | Pass     |
| 8   | Malformed response envelope / HTML / empty | `UNVERIFIED_COUNT`                                             | Pass     |
| 9   | Light JSON without total count             | `UNVERIFIED_COUNT` (never uses `organic.length`)               | Pass     |
| 10  | Arabic query preservation                  | Unquoted `allintitle:`, `q=` first, NFC intact                 | Pass     |
| 11  | Query optimization rewrite                 | `QUERY_MISMATCH` (`QUERY_OPTIMIZED_OR_REWRITTEN`)              | Pass     |
| 12  | `detected_query` mismatch                  | `QUERY_MISMATCH` (`DETECTED_QUERY_MISMATCH`)                   | Pass     |
| 13  | Spelling correction applied                | `QUERY_MISMATCH` (`SPELLING_CORRECTION_APPLIED`)               | Pass     |
| 14  | Country mismatch                           | `MARKET_MISMATCH` (`COUNTRY_MISMATCH`)                         | Pass     |
| 15  | Missing language metadata                  | `UNVERIFIED_COUNT` (`MISSING_LANGUAGE_METADATA`)               | Pass     |
| 16  | Authentication errors (401 / 403)          | `UNVERIFIED_COUNT` (`AUTH_ERROR_401/403`)                      | Pass     |
| 17  | Rate limit (429)                           | `UNVERIFIED_COUNT` (`RATE_LIMITED_429`)                        | Pass     |
| 18  | Credit reconciliation uncertainty          | `PENDING` when deliveries lack full balance sync               | Pass     |
| 19  | Secret redaction                           | Strips tokens, Bearer headers, passwords, `request_id`, emails | Pass     |

## 3. Live Validation & Sanitized Fixtures

- **6/6** original pilot keywords returned HTTP `200` Full JSON with verified `general.results_cnt` (`eg-1`: `71`, `eg-2`: `331`, `eg-3`: `63`, `sa-1`: `56`, `sa-2`: `318`, `sa-3`: `321`).
- **2/3** supplemental EG Mangools keywords returned HTTP `200` Full JSON (`لاندسكيب`: `75`, KGR `0.47` `MODERATE`; `شركات لاند سكيب`: `291`, KGR `3.23` `HIGH_COMPETITION`); **1/3** (`نجيل صناعي للحوائط`) returned HTTP `200` with a `0`-byte empty body (`UNVERIFIED_COUNT` / `MALFORMED_RESPONSE_ENVELOPE`, not retried).
- All 9 live fixtures + 1 preflight fixture + 1 disclosed `400` validation fixture under `docs/kgr/fixtures/brightdata-*.json` are sanitized (`request_id`, account hashes, and tokens redacted).

## 4. Formatting, JSON, Secret Scan & Working Tree

- `pnpm exec prettier --check docs/kgr/` — passed.
- JSON validation across all `docs/kgr/phase-kgr-1b-*.json` and `docs/kgr/fixtures/brightdata-*.json` — all valid.
- Secret scan across `docs/kgr/` and `scratch/kgr-phase-1b/` (excluding gitignored `.env.brightdata`) — zero leaked API tokens, Bearer secrets, passwords, emails, or account hashes.
- `git status --porcelain` diff against pre-phase snapshot — zero production, schema, Docker, or Phase KGR-1 files modified.
