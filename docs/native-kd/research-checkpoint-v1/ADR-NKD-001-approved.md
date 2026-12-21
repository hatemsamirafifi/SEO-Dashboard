# ADR-NKD-001 (Approved & Enforced) — Candidate-Specific Engine C Activation Gates

**Status:** `APPROVED_AND_ENFORCED`  
**Contract version:** `adr_nkd_001_approved_v1`  
**Implementation commit:** `dfee0c336f670042fabbb0a524a491e5cb58a957`  
**Files:**
- `src/server/lib/keyword-difficulty/market-level-activation-gates.ts`
- `src/server/lib/keyword-difficulty/kd-engines.ts`
- `src/server/lib/keyword-difficulty/market-level-activation-gates.test.ts`
- `src/server/lib/keyword-difficulty/kd-engines.test.ts`
- `scripts/market-level-kd-study-intake-commands.ts`

---

## Decision enforced

1. **Five universal mandatory gates (all candidates, never waived):**
   - `evidenceProvenanceAndSufficiencyVerified`
   - `providerLicensingAndDerivedRightsVerified`
   - `independentMarketValidationPassed`
   - `externalCriterionValidityPassed`
   - `ownerActivationAndCalibrationSignoffRecorded`
   *(Currently all five are `false`.)*

2. **Two conditional authority gates:**
   - `independentUrlAuthoritySourceGate`
   - `authorityLicensingGate`
   - For **`serp_only`** candidates (`native_serp_competition_v1`, `native_serp_competition_v2`): explicitly reported as `{ applicable: false, requiredForCandidate: false, status: "not_applicable_to_serp_only", verified: null }`. Never `true`, never falsely `false`.
   - For **authority-enhanced** candidates (`opr_enhanced_competition_v1`, `native_opr_enhanced_v2`, `seranking_url_authority_v1`, and unknown IDs matching `/(opr|authority|seranking|backlink|domain_rating|page_rank)/i`): BOTH gates are strictly mandatory (`applicable: true, requiredForCandidate: true`) and block when omitted or `false`.

3. **Anti-spoofing & unauthorized branch protection (`CandidateActivationGateError`):**
   - Rejects `bypassAuthorityVerification: true`.
   - Rejects non-canonical casing spoofing for registered candidate IDs.
   - Rejects exact authority-mode mismatches (including cross-authority spoofing).
   - Rejects unknown authority-like candidate IDs claiming `serp_only`.
   - Rejects `requestedScoringBranch` mismatches against the authority-mode-derived branch (`serp_only_opr_independent` vs `authority_enhanced_branch`).

4. **Engine C unconditional pin:**
   - `assembleSeparatedKdEngines` defaults to `native_serp_competition_v1` / `serp_only` and always returns:
     - `status: "inactive_blocked"`
     - `activationAllowed: false`
     - `numericKd: null`
     - `isValidatedKd: false`
   - `evaluateCandidateActivationGates` always appends `engine_c_production_activation_hard_pinned_inactive` to `blockers`, even if all technical gates evaluate `true`.

5. **Non-claims preserved:**
   - `oprIndependenceIsNotProofOfAccuracy: true`
   - `humanAgreementAloneInsufficient: true`
