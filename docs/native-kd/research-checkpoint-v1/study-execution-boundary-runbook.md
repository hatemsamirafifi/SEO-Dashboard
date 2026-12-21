# Study Execution Boundary Runbook — `market-level-kd-validation-v1`

**Candidate checkpoint:** `42173652b32a22a07e2be8eeb3f219647e55158a`  
**Study CLI:** `scripts/market-level-kd-study-cli.ts` (`18` implemented subcommands)  
**Current state:** Offline validation/dry-run ONLY. All live/locked stages fail closed (`exit 2`, `0` network calls).  
**Engine C state:** `inactive_blocked`, `activationAllowed: false`, `numericKd: null`, `isValidatedKd: false`.

---

## Unmet prerequisites blocking protocol freeze & live acquisition

1. **Statistical acceptance confirmation:** Confirm acceptance of `rho_hat >= 0.50` binding (~50% joint pass probability at $\rho_{\text{true}} = 0.50$; ~81.5% at $\rho_{\text{true}} = 0.55$) — see [statistical-acceptance-verification.md](./statistical-acceptance-verification.md).
2. **Owner approval reference:** Supply an explicit `--owner-approval-ref <REF>` for `freeze-protocol`.
3. **Serper written 10-point authorization:** Send [serper-authorization-request-ready-to-send.md](./serper-authorization-request-ready-to-send.md) and file written reply.
4. **Public HTML legal/policy clearance:** Sign off per-origin `robots.txt`, terms, derived commercial reuse, and accountable owner.
5. **Quota / credit verification:** Verify `>= 882` Serper credits available (do not confuse free/prepaid credits with commercial licensing).
6. **Reviewer procurement:** 3 blinded reviewers (`1,080` primary ratings) + 1 independent adjudicator (`54–90` cases).

---

## Exact CLI commands across all 14 lifecycle stages

*(Run inside offline Docker during dry-runs; replace `<paths>` and `<owner-ref>` only when genuinely approved.)*

| # | Stage | Command | Current offline status |
|---:|---|---|---|
| 0 | **Validate & preview freeze** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts validate-protocol --protocol reports/native-kd/owner-approval-checkpoint/final-study-protocol-for-approval.md` | PASS (`exit 0`, `valid: true`) |
| 0b | **Freeze protocol (when approved)** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts freeze-protocol --protocol reports/native-kd/owner-approval-checkpoint/final-study-protocol-for-approval.md --owner-approval-ref <OWNER_REF> --out <protocol-lock.json>` | Blocked without `<OWNER_REF>` (`--dry-run` exits `0`) |
| 1 | **Provider authorization preflight** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts provider-preflight` (`--report-only` for status JSON) | `exit 2` (`BLOCKED_PENDING_WRITTEN_AUTHORIZATION`) |
| 2 | **Quota & budget verification (dry-run)** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts validate-manifest --input reports/native-kd/owner-approval-checkpoint/corrected-acquisition-budget.json && pnpm exec tsx scripts/market-level-kd-study-cli.ts acquisition-dry-run --manifest reports/native-kd/owner-approval-checkpoint/corrected-acquisition-budget.json` | PASS (`882` Serper, `3` waves, `0` executed) |
| 3 | **T0 SERP acquisition (360 kw)** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts acquire-serp` | `exit 2` (`BLOCKED_LIVE_ACQUISITION_NOT_AUTHORIZED`) |
| 4 | **Authorized T0 HTML extraction** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts extract-page-evidence` | `exit 2` (`BLOCKED_LIVE_CRAWL_NOT_AUTHORIZED`) |
| 5 | **Evidence integrity verification** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts validate-evidence --input <frozen-evidence.json>` | Ready offline |
| 6 | **Blinded reviewer workbooks (3+1)** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts generate-review-workbooks --input <cases.json> --seed <seed> --reviewers r1,r2,r3 --out-dir <out-dir>` | Ready offline |
| 7 | **Human submission validation & agreement** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts validate-human-submissions --workbook <reviewer-1.json> --submission <sub-1.json>`, `evaluate-agreement --submissions <subs.json> [--adjudication <adj.json>]`, and `validate-adjudication --input <adj.json>` | Ready offline |
| 8 | **T+30d SERP acquisition (240 holdout kw)** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts acquire-serp` *(30 genuine calendar days post-T0)* | `exit 2` (hard-blocked) |
| 9 | **T+90d SERP acquisition (240 holdout kw)** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts acquire-serp` *(90 genuine calendar days post-T0; no compression)* | `exit 2` (hard-blocked) |
| 10 | **Development investigation (60 kw)** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts investigate-dev --input <rows.json>` | Ready offline |
| 11 | **Calibration fitting (60 kw)** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts fit-calibration --input <rows.json> --lock <protocol-lock.json>` | Locked until protocol frozen |
| 12 | **Model & threshold freezing** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts freeze-model --calibration <cal.json> --lock <protocol-lock.json> --owner-approval-ref <REF> --model-sha256 <SHA256> --out <model-lock.json>` | Locked until owner ref |
| 13 | **Holdout unlocking (single, irreversible)** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts unlock-holdout --lock <protocol-lock.json> --reliability <reliability.json> --model-freeze <model-lock.json> --owner-unlock-ref <REF> --out <unlocked-lock.json>` | Locked |
| 14 | **Final independent evaluation & decision** | `pnpm exec tsx scripts/market-level-kd-study-cli.ts evaluate-holdout --input <rows.json> --lock <unlocked-lock.json>` then `final-decision` | `activationAllowed: false` unconditionally |
