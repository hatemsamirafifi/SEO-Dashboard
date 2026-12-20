# Statistical Acceptance Verification — Option C Temporal Holdout (`N = 240`)

**Study ID:** `market-level-kd-validation-v1`  
**Candidate:** `native_serp_competition_v1` (`authorityMode: serp_only`)  
**Machine-readable evidence:** [statistical-acceptance-verification.json](./statistical-acceptance-verification.json)  
**Method:** Analytical Fisher-$z$ / Bonett–Wright Spearman variance ($\text{SE}_z(\rho) = \sqrt{(1 + \rho^2/2)/(N_{\text{eff}} - 3)}$) cross-checked with deterministic seeded Gaussian-copula pair-clustered Monte Carlo (`seed = 20261220`, `20,000` replications per scenario, zero network calls, zero genuine holdout data inspected).

---

## 1. Acceptance rule under verification (unchanged — no relaxation)

- Observed Spearman correlation: $\hat{\rho}_s \ge 0.50$
- Lower 95% Bonett–Wright confidence bound: $\text{LB}_{95} > 0.30$
- Null reference: $\rho_0 = 0.20$ (two-sided $\alpha = 0.05$; Holm sensitivity $\alpha = 0.025$)

---

## 2. Critical finding & correction of prior Note 1

> **Prior error flagged:** `reports/native-kd/owner-approval-checkpoint/external-validity-statistical-review.md` §3 Note 1 erroneously stated: *"The lower-bound condition is the binding one."*

At $N = 240$, 10% exclusion ($N_{\text{usable}} = 216$), and `deff = 1.10` ($N_{\text{eff}} = 196.36$), $\text{LB}_{95} > 0.30$ is already satisfied once $\hat{\rho}_s > \mathbf{0.4274}$.

Across **all 125 cells** of the full sensitivity grid (`exclusionRate ∈ {0%, 10%, 20%, 25%, 30%}`, `deff ∈ {1.00, 1.10, 1.15, 1.25, 1.35}`, `ρ_true ∈ {0.40, 0.45, 0.50, 0.55, 0.60}`), **`cellsWhereLb95BindsInGrid = 0`**.  
Therefore, **$\hat{\rho}_s \ge 0.50$ is strictly the binding constraint** of the PASS rule — NOT $\text{LB}_{95} > 0.30$.

Consequently, hypothesis-test power against $\rho_0 = 0.20$ (**99.63%** at $\rho_{\text{true}} = 0.50$) is fundamentally different from the **joint probability of passing the complete acceptance rule** (**50.00%** at $\rho_{\text{true}} = 0.50$).

---

## 3. Expected case (`N = 240`, `10%` exclusion → `N_usable = 216`, `deff = 1.10` → `N_eff = 196.36`)

| $\rho_{\text{true}}$ | Power vs $\rho_0=0.20$ ($\alpha=0.05$) | Holm ($\alpha=0.025$) | $P(\hat{\rho}_s \ge 0.50)$ | $P(\text{LB}_{95} > 0.30)$ | **Joint Pass Prob** | MC Joint (`20k`) | Diff |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0.40 | 85.34% | 78.16% | 4.63% | 32.88% | **4.63%** | 4.44% | −0.19% |
| 0.45 | 96.78% | 94.29% | 19.60% | 64.44% | **19.60%** | 19.07% | −0.53% |
| **0.50** | **99.63%** | **99.20%** | **50.00%** | **88.75%** | **50.00%** | **50.00%** | **0.00%** |
| 0.55 | 99.98% | 99.95% | 81.47% | 98.19% | **81.47%** | 82.58% | +1.11% |
| 0.60 | 100.00% | 100.00% | 96.72% | 99.88% | **96.72%** | 97.23% | +0.51% |

- Critical $\hat{\rho}_{\min}$ for $\text{LB}_{95} > 0.30$: **0.4274**
- Bonett–Wright 95% CI when $\hat{\rho}_s = 0.50$: **`[0.3798, 0.6036]`**
- Monte Carlo validation across all 12 scenarios: max |diff| joint pass = **0.0111**, max |diff| power = **0.0047**.

---

## 4. Sensitivity to cluster dependence (`deff`, `10%` exclusion)

| `deff` | $N_{\text{eff}}$ | Critical $\hat{\rho}$ for $\text{LB}_{95}>0.30$ | 95% CI at $\hat{\rho}=0.50$ | Power at $\rho=0.50$ | Joint pass at $\rho=0.50$ | Joint pass at $\rho=0.55$ |
|---:|---:|---:|---|---:|---:|---:|
| 1.00 | 216.00 | 0.4216 | `[0.3858, 0.5991]` | 99.81% | 50.00% | 82.63% |
| 1.10 | 196.36 | 0.4274 | `[0.3798, 0.6036]` | 99.63% | 50.00% | 81.47% |
| 1.15 | 187.83 | 0.4303 | `[0.3769, 0.6058]` | 99.50% | 50.00% | 80.93% |
| 1.25 | 172.80 | 0.4357 | `[0.3712, 0.6099]` | 99.16% | 50.00% | 79.92% |
| 1.35 | 160.00 | 0.4409 | `[0.3657, 0.6139]` | 98.71% | 50.00% | 79.01% |

---

## 5. Sensitivity to missing evidence / abstention / exclusion (`deff = 1.10`)

| Exclusion | $N_{\text{usable}}$ | $N_{\text{eff}}$ | Critical $\hat{\rho}$ for $\text{LB}_{95}>0.30$ | 95% CI at $\hat{\rho}=0.50$ | Power at $\rho=0.50$ | Joint pass at $\rho=0.50$ | Joint pass at $\rho=0.55$ |
|---:|---:|---:|---:|---|---:|---:|---:|
| 0% | 240 | 218.18 | 0.4210 | `[0.3864, 0.5986]` | 99.83% | 50.00% | 82.75% |
| 10% | 216 | 196.36 | 0.4274 | `[0.3798, 0.6036]` | 99.63% | 50.00% | 81.47% |
| 20% | 192 | 174.55 | 0.4350 | `[0.3719, 0.6094]` | 99.21% | 50.00% | 80.04% |
| 25% | 180 | 163.64 | 0.4394 | `[0.3673, 0.6128]` | 98.85% | 50.00% | 79.27% |
| 30% | 168 | 152.73 | 0.4442 | `[0.3622, 0.6164]` | 98.35% | 50.00% | 78.46% |

*(Note: Even in the severe `25%` exclusion + `deff = 1.15` Monte Carlo check, joint pass at $\rho_{\text{true}}=0.50$ is 49.57% MC / 50.00% analytical, and at $\rho_{\text{true}}=0.55$ is 79.65% MC / 78.75% analytical. In the stress `30%` exclusion + `deff = 1.25` check, joint pass at $\rho_{\text{true}}=0.60$ is 94.45% MC / 93.55% analytical.)*

---

## 6. Protocol freeze impact

**Protocol freezing is intentionally STOPPED** (`protocolFreezeStatus: "NOT_FROZEN_PENDING_ACCEPTANCE_CONFIRMATION_AND_OWNER_REF"`):

1. No thresholds were altered or relaxed.
2. The owner must explicitly confirm whether a **50% joint pass probability at true $\rho = 0.50$** (requiring true $\rho \approx 0.55$ for ~81% pass probability, or $\rho \approx 0.60$ for ~97%) is accepted as intended strictness — **or** explicitly approve an amended acceptance rule before freezing.
3. No `--owner-approval-ref` string was provided by the owner; none was fabricated.
