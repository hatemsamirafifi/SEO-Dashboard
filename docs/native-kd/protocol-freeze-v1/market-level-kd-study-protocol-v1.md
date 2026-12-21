# Frozen Study Protocol v1 — `market-level-kd-validation-v1`

**Status:** `APPROVED_BY_OWNER_READY_FOR_FREEZE`  
**Owner Approval Reference:** `OPENSEO-NKD-MARKET-V1-OWNER-APPROVAL-001`  
**Approval Date:** `2026-12-21`  
**Linked Candidate Code Commit:** `42173652b32a22a07e2be8eeb3f219647e55158a` (tree `945114d39a4ac4ecae432790f1711ddbb3d8dfa6`)  
**Linked Research Checkpoint Docs Commit:** `c4291429d900fd31c4557f6678379678b2a80a05` (tree `d4d53b3a60081b2b582b9e0b86d335458fbd1342`)  
**Scope:** OpenSEO Native KD Engine C — General Market-Level Organic Keyword Difficulty ONLY. Personalized KD and website-specific ranking probability are explicitly outside scope.

Machine-checkable declarations (validated and locked by `scripts/market-level-kd-study-cli.ts`):

```
studyId: market-level-kd-validation-v1
candidateVersion: native_serp_competition_v1
authorityMode: serp_only
ownerApprovalRef: OPENSEO-NKD-MARKET-V1-OWNER-APPROVAL-001
totalKeywords: 360
N = 360
development: 60
calibration: 60
holdout: 240
minimumIndependentClusters: 240
temporalSampleSize: 240
followUpWaves: 2
totalObservationWaves: 3
temporalWaves: T0, T+30d, T+90d
reviewerCount: 3
adjudicatorCount: 1
cohort60HoldoutReuseAllowed: false
```

Engine C state (unconditional, unchanged by this protocol freeze):

```
status: inactive_blocked
activationAllowed: false
numericKd: null
isValidatedKd: false
```

> **Authorization boundary notice:** This owner approval authorizes freezing this protocol and archiving the durable study specification. It does **NOT** constitute Serper commercial derivative-use authorization, public HTML legal/policy clearance, live acquisition authorization, or Engine C production activation. Zero live provider/AI calls and zero spending are authorized by this document alone.

---

## 1. Explicit Owner Approval Record

Recorded verbatim from the project owner instruction on `2026-12-21`:

- **Owner approval reference:** `OPENSEO-NKD-MARKET-V1-OWNER-APPROVAL-001`
- **Approved product scope:** General Market-Level Keyword Difficulty only; candidate `native_serp_competition_v1`; authority mode `serp_only`; Personalized KD outside scope; no OPR dependency.
- **Approved study design:** Option B — `N = 360` keyword cases (`development: 60`, `calibration: 60`, `independent holdout: 240`), at least `240` independent topical clusters, Egypt (`EG`, `2818`) and Saudi Arabia (`SA`, `2682`), Arabic (`ar`) and English (`en`), `3` independent blinded human reviewers + `1` independent adjudicator; all 4 market-by-language cells remain strictly **exploratory**.
- **Approved temporal design:** Option C — full `240`-keyword holdout observed at `T0` (`360` keywords), `T+30d` (`240` holdout keywords), and `T+90d` (`240` holdout keywords); maximum Serper request ceiling **`882`** including 5% retries (`840` base + `42` retry); genuine 90-day calendar observation period with zero date compression or simulation.
- **Approved external validity acceptance criteria (no relaxation):**
  - Observed Spearman correlation $\hat{\rho}_s \ge 0.50$.
  - Lower 95% confidence bound (Bonett–Wright / cluster-bootstrap) $\text{LB}_{95} > 0.30$.
  - Null reference $\rho_0 = 0.20$.
- **Explicit statistical acknowledgement:** The owner explicitly acknowledges that hypothesis-test power against $\rho_0 = 0.20$ (`99.63%` at $\rho_{\text{true}} = 0.50$) is NOT equivalent to the joint probability of passing the complete acceptance rule (`50.00%` at $\rho_{\text{true}} = 0.50$, `81.47%` at $\rho_{\text{true}} = 0.55$, `96.72%` at $\rho_{\text{true}} = 0.60$).
- **Non-fabrication notice:** Recording `OPENSEO-NKD-MARKET-V1-OWNER-APPROVAL-001` does **NOT** create, imply, or fabricate a cryptographic signature, notarized legal signature, or third-party provider authorization.

---

## 2. Objective and Construct Boundary

Determine whether `native_serp_competition_v1` — a SERP-only, market-level organic competition scorer — (a) agrees with blinded human expert judgment of market-level organic competition better than both single-feature baselines out of sample, and (b) tracks a non-circular external entrenchment criterion measured prospectively over 90 calendar days.

Both conditions are required. Neither alone validates Keyword Difficulty.

- **Target construct:** general market-level organic competition (how difficult a *typical* new page would find entering the organic top 10, independent of any specific website, user account, project ID, or GSC property).
- **Explicit non-objectives:** no personalized ranking probability, no numeric KD emitted for real keywords during the study, no Engine C activation, no authority-enhanced candidate validation, and no substitution of human agreement for external criterion validity.

---

## 3. Candidate Under Test (Frozen — Unchanged)

`native_serp_competition_v1` uses six features with fixed weights frozen in `src/server/lib/keyword-difficulty/stage-a-candidate-scoring.ts` (SHA-256 `1957f29b63eb003790ee2e021a7f4b7799811d4cecb1cd29243991e69964a6c0`; weights JSON SHA-256 `1cb0cc7a85890ea5405409e57a7a0e72e762e780773e45f15481d4bf393842d2`):

| Feature | Frozen Weight |
|---|---:|
| `titleRelevance01` | 0.28 |
| `intentAlignment01` | 0.20 |
| `pageStructuralStrength01` | 0.22 |
| `domainDiversity01` | 0.12 |
| `rootVsDeepFormatConvergence01` | 0.08 |
| `serpCompositionPressure01` | 0.10 |
| **Total** | **1.00** |

Any weight or formula change voids this frozen protocol and requires a new study ID.

---

## 4. Study Design & Sampling Parameters

| Element | Locked Value |
|---|---|
| Human-review design | Option B: `360` keywords (`60` development / `60` calibration / `240` holdout) |
| External-criterion design | Option C: all `240` holdout keywords observed at `T0`, `T+30d`, `T+90d` |
| Independent topical clusters | `>= 240` (`clusterGroupId`), cluster-atomic partition assignment (`maxMeanClusterSize <= 1.5`) |
| Markets / Google location codes | `EG` (`2818`), `SA` (`2682`) |
| Languages | `ar`, `en` |
| Market × language cells (exploratory only) | `EG-ar`, `EG-en`, `SA-ar`, `SA-en` — `90` each (`15` dev / `15` cal / `60` holdout) |
| Industries | `>= 7` distinct verticals (9 target strata defined in `acquisition-manifest-v1.json`) |
| Intents | `informational`, `commercial`, `transactional` (brand/navigational excluded from criterion) |
| Competition strata | `weak`, `moderate`, `strong` |
| Tail tiers | `head`, `mid_tail`, `long_tail` |
| Human review panel | `3` blinded reviewers + `1` independent adjudicator |
| Observation waves | `3` (`T0`, `T+30d`, `T+90d`), `2` follow-up waves, genuine 90-day wall clock |
| Serper request ceiling | **`882`** (`360` T0 + `240` T+30d + `240` T+90d + `42` retry at 5%) |
| Public HTML GETs (T0 only, pending legal clearance) | `3,600` target URLs + `720` est / `1,080` max `robots.txt` = `4,320` est / `4,680` ceiling; `0` in follow-ups |
| Device | `desktop`, fixed across all waves |
| Legacy Cohort-60 & Stage A reuse | Prohibited (`cohort60HoldoutReuseAllowed: false`, `excludedLegacyCohorts: ["NATIVE_KD_VALIDATION_COHORT_60"]`) |

---

## 5. Hypotheses, Verified Operating Characteristics & Analysis Plan

No thresholds may be relaxed or modified after observing genuine study outcomes.

### 5.1 Primary endpoint 1 — human agreement (holdout, `N = 240`)

- Spearman $\rho_s$ between candidate score and blinded human consensus: $H_0: \rho = 0.40$ vs $H_1: \rho = 0.65$ (two-sided $\alpha = 0.05$).
- Co-requirement: candidate beats both single-feature baselines (`titleRelevance01`, `domainDiversity01`) via paired cluster-bootstrap intervals.
- Verified power (Bonett–Wright, `N_eff = 196.4`, 10% abstention, `deff = 1.10`): `99.35%`.

### 5.2 Primary endpoint 2 — external criterion (Option C holdout, `240 × 3` waves)

Spearman $\rho_s$ between candidate score and the pre-registered `entrenchmentIndex` computed from `T0 / T+30d / T+90d` organic top-10 composition:

- **Pass rule (strict, unchanged):** $\hat{\rho}_s \ge 0.50$, lower 95% confidence bound $\text{LB}_{95} > 0.30$, pre-registered direction holds (higher score ⇒ higher stability, lower churn, lower newcomer entry), and candidate beats both `titleRelevance01` and `domainDiversity01` against the same criterion.
- **Null reference:** $\rho_0 = 0.20$ (two-sided $\alpha = 0.05$; Holm sensitivity $\alpha = 0.025$).
- **Verified operating characteristics (`N_usable = 216`, `deff = 1.10`, `N_eff = 196.36`; `docs/native-kd/research-checkpoint-v1/statistical-acceptance-verification.json`, 20,000-rep deterministic Monte Carlo, seed `20261220`, max |diff| joint pass `0.0111`):**
  - Critical $\hat{\rho}_{\min}$ for $\text{LB}_{95} > 0.30$: **`0.4274`**. Across all 125 grid cells (`0%–30%` exclusion, `deff 1.00–1.35`), **$\hat{\rho}_s \ge 0.50$ is strictly the binding constraint** (correcting prior `external-validity-statistical-review.md` §3 Note 1).
  - At $\rho_{\text{true}} = 0.50$: hypothesis power vs $\rho_0=0.20$ = `99.63%`; $P(\text{LB}_{95}>0.30)$ = `88.75%`; **joint acceptance probability = `50.00%`**.
  - At $\rho_{\text{true}} = 0.55$: hypothesis power = `99.98%`; **joint acceptance probability = `81.47%`**.
  - At $\rho_{\text{true}} = 0.60$: hypothesis power = `100.00%`; **joint acceptance probability = `96.72%`**.
  - At $\rho_{\text{true}} = 0.45$: **joint acceptance probability = `19.60%`**; at $\rho_{\text{true}} = 0.40$: **`4.63%`**.

### 5.3 Secondary endpoints & marginals

- Secondary: Kendall $\tau_b \ge 0.50$, pairwise ordering accuracy $\ge 0.78$, Krippendorff $\alpha_{\text{ordinal}} \ge 0.65$, mean pairwise quadratic-weighted Cohen $\kappa_w \ge 0.70$, preregistered ordinal calibration MAE / Brier / ECE.
- Market marginals (`EG = 120`, `SA = 120`) and language marginals (`ar = 120`, `en = 120`): 2-test Holm families ($\alpha = 0.025$), power `80.94%` at $\rho_1=0.65$ / `94.93%` at $\rho_1=0.70$ vs $\rho_0=0.40$.
- **Four Market × Language cells (`n = 60` each):** strictly **exploratory only** (`37.1%` power at Holm $\alpha = 0.0125$, $\rho_1=0.65$); no confirmatory per-cell claims permitted.

---

## 6. Sampling, Evidence, Human-Review & Holdout Discipline

1. **Zero legacy contamination:** All `NATIVE_KD_VALIDATION_COHORT_60` keywords/clusters and all Stage A frozen artifacts (`11/11`) are excluded and preserved untouched.
2. **Cluster-atomic partitions:** `assignTopicalClustersDeterministic` precedes stratified assignment; `detectMarketDatasetLeakage` rejects keyword, cluster, or domain leakage across partitions.
3. **Evidence governance:** `authorityMode: "serp_only"`, fixed Google location code (`2818`/`2682`), fixed `desktop`, raw payloads & raw HTML never archived, tenant-scoped retention only (`crossTenantGlobalSharingAllowed: false`).
4. **Blinding & attestations:** 3 separate randomized workbooks (`anonymousCaseId` only; forbidden score keys rejected); 1 independent adjudicator who does not rate pass 1; mandatory human-only/no-AI/no-external-KD attestations (procedural declarations, not cryptographic proof).
5. **Single irreversible holdout discipline:** `development` (`60`) read-only investigation; `calibration` (`60`) mapping fit only under frozen lock; `freeze-model` required before `unlock-holdout` (single unlock, no re-runs); `evaluate-holdout` runs once.
6. **Non-circular external criterion:** Never reuses any of the 6 candidate features, OPR, or Mangools/vendor KD. Failure caps output at research-only with `isValidatedKd: false`, `numericKd: null`, and Engine C `inactive_blocked`.

---

## 7. Governance, ADR-NKD-001 & Remaining External Blockers

Under approved and enforced **ADR-NKD-001** (`adr_nkd_001_approved_v1`, commit `dfee0c33`):
- Five universal gates remain mandatory and `false`: `evidenceProvenanceAndSufficiencyVerified`, `providerLicensingAndDerivedRightsVerified`, `independentMarketValidationPassed`, `externalCriterionValidityPassed`, `ownerActivationAndCalibrationSignoffRecorded`.
- For `serp_only` candidates, `independentUrlAuthoritySourceGate` and `authorityLicensingGate` are reported explicitly as `not_applicable_to_serp_only` (`verified: null`).

| Gate / Prerequisite | State |
|---|---|
| Owner protocol approval (`OPENSEO-NKD-MARKET-V1-OWNER-APPROVAL-001`) | **satisfied** |
| Statistical acceptance criteria approved without relaxation | **satisfied** |
| Frozen protocol lock (`protocol-lock-v1.json`) | **created on freeze step** |
| Serper written 10-point commercial derivative-use confirmation | **BLOCKED — not received** |
| Public HTML legal/policy clearance (`robots.txt`, terms, derived reuse, owner) | **BLOCKED — not granted** |
| Separate live execution authorization (`acquire-serp` / `extract-page-evidence`) | **BLOCKED — not authorized** |
| Human-review panel procurement (`3` reviewers + `1` adjudicator) | **not started** |
| Engine C production activation | **hard-pinned `inactive_blocked`** |

---

## 8. Post-Freeze Amendment Rule

Any post-freeze change to the candidate formula, weights, partitions, strata, rubric, temporal sample (`240`), observation waves (`3` over genuine 90 calendar days), or acceptance rule (`rho_hat >= 0.50`, `LB_95 > 0.30`, `rho_0 = 0.20`) voids this freeze and requires a new study ID.
