/**
 * Stage A Native KD Corrected 20-Keyword Egypt/Saudi Manifest, Multi-Provider
 * Licensing Assessment, Bounded Live Budget & Deterministic Approval Envelope.
 *
 * Strictly preparation-only (`dryRunOnly: true`, `executedRequests: 0`,
 * `creditsSpent: 0`, `$0` paid expenditure). Engine C stays `inactive_blocked`.
 */
import { createHash } from "node:crypto";
import { assessOpenPageRankGovernance } from "@/server/lib/openpagerank/licensing";
import { planOpenPageRankBulkTargets } from "@/server/lib/openpagerank/normalize";
import {
  STAGE_A_NATIVE_KD_MANIFEST,
  type StageAManifestRow,
  type StageANiche,
} from "./stage-a-native-kd-manifest-data";

export { STAGE_A_NATIVE_KD_MANIFEST, type StageAManifestRow, type StageANiche };

export function computeStageAManifestAllocation(
  rows: readonly StageAManifestRow[] = STAGE_A_NATIVE_KD_MANIFEST,
) {
  const byNiche: Record<StageANiche, number> = {
    sports_construction: 0,
    healthcare: 0,
    real_estate: 0,
    local_services: 0,
    ecommerce: 0,
  };
  const byIntent: Record<StageAManifestRow["intent"], number> = {
    informational: 0,
    commercial: 0,
    transactional: 0,
  };
  const byTier: Record<StageAManifestRow["tier"], number> = {
    head: 0,
    mid_tail: 0,
    long_tail: 0,
  };
  let egyptCount = 0;
  let saudiCount = 0;
  let arabicCount = 0;
  let englishCount = 0;

  for (const r of rows) {
    if (r.countryCode === "EG") egyptCount += 1;
    else saudiCount += 1;
    if (r.hl === "ar") arabicCount += 1;
    else englishCount += 1;
    byNiche[r.niche] += 1;
    byIntent[r.intent] += 1;
    byTier[r.tier] += 1;
  }

  return {
    totalKeywords: rows.length,
    egyptCount,
    saudiCount,
    arabicCount,
    englishCount,
    byNiche,
    crossNicheCount: rows.length - byNiche.sports_construction,
    byIntent,
    byTier,
    deviceProvenance: "default_unverified_no_device_param" as const,
  };
}

export function buildStageANativeKdPilotPlan(options?: {
  oprDerivedUseAuthorized?: boolean;
  serperFreeBalanceVerified?: boolean;
  oprDomainsUsed?: number;
  oprDomainsRemaining?: number;
  oprMonthlyLimit?: number;
  serperMonthlyCommittedUnits?: number;
}) {
  const oprAuthorized = options?.oprDerivedUseAuthorized ?? false;
  const serperVerified = options?.serperFreeBalanceVerified ?? false;
  const oprGovernance = assessOpenPageRankGovernance({
    planTier: "free",
    cachePolicy: "request_scoped",
  });

  const executionMode = oprAuthorized
    ? ("candidate_a_and_b_authorized" as const)
    : ("candidate_a_only" as const);

  const authorizationCaps = {
    serperSearchRequestsMax: 20,
    oprUniqueRegisteredDomainsMax: 200,
    oprBulkRequestsMax: 2,
    oprIncludeHistory: false as const,
    oprProcessingMode: "request_scoped_no_persistent_mirror" as const,
    maxPaidExpenditureUsd: 0 as const,
    seRankingRequests: 0 as const,
    mangoolsRequests: 0 as const,
    brightDataRequests: 0 as const,
    externalAiRequests: 0 as const,
  };

  const canonicalPayload = {
    planVersion: "stage-a-native-kd-v1",
    executionMode,
    manifestIds: STAGE_A_NATIVE_KD_MANIFEST.map((m) => ({
      id: m.id,
      keyword: m.keyword,
      locationCode: m.locationCode,
      hl: m.hl,
      serperDeviceProvenance: m.serperDeviceProvenance,
    })),
    authorizationCaps,
  };

  const approvalDigestSha256 = createHash("sha256")
    .update(JSON.stringify(canonicalPayload))
    .digest("hex");

  return {
    dryRunOnly: true as const,
    executedRequests: 0 as const,
    creditsSpent: 0 as const,
    engineCState: {
      status: "inactive_blocked" as const,
      activationAllowed: false as const,
      numericKd: null,
    },
    executionMode,
    manifest: STAGE_A_NATIVE_KD_MANIFEST,
    allocation: computeStageAManifestAllocation(STAGE_A_NATIVE_KD_MANIFEST),
    authorizationCaps,
    observedAccountBalances: {
      openPageRank: {
        tier: "free" as const,
        used: options?.oprDomainsUsed ?? 13,
        remaining: options?.oprDomainsRemaining ?? 29987,
        limit: options?.oprMonthlyLimit ?? 30000,
        rpm: 60,
        resetsAt: "2027-01-01",
      },
      serper: {
        freeBalanceConfirmedInDashboard: serperVerified,
        localMonthlyCommittedUnitsDec2026:
          options?.serperMonthlyCommittedUnits ?? 0,
        localHistoricalNov2026Units: 2,
        localDailyCap: 50,
        localMonthlyCap: 500,
        note: "Serper provides no read-only account balance API endpoint; confirm free-tier quota in Serper dashboard prior to dispatch.",
      },
      eligibleLocalSerpReuseCount: 0,
      eligibleReuseNote:
        "Existing local D1 serp_organic_snapshots were captured 2026-10-31..2026-11-04 (>24h/33+ days stale).",
    },
    licensingAssessment: {
      oprGovernance,
      serperTermsNote:
        "Published Serper Usage License prohibits modifying, preparing derivative works of, decompiling, or mirroring serper.dev materials as-is; OpenSEO runs 20 ephemeral non-redistributed SERP lookups solely for internal Stage A feasibility evaluation and does not build a mirror search index.",
      oprTermsNote:
        "Published Keywords Everywhere Terms (2023-05-30 Section 5) retain provider IP without explicit authorization for derivative KD models; Candidate B remains synthetic-only unless operator explicitly authorizes research evaluation.",
      publicPageStructureNote:
        "Lightweight public HTML structure collection strictly honors robots.txt, SSRF blocks private IPs/metadata, caps redirects/bytes, never bypasses anti-bot/WAF controls, and discards raw HTML without archiving.",
      providerSupportContacted: false as const,
      writtenAuthorizationFabricated: false as const,
      userSettingsCannotOverrideProviderTerms: true as const,
      candidateBFallbackRule:
        "If derived use of OPR outputs is not supported under applicable terms, retain Candidate B as synthetic-only and proceed with Candidate A.",
    },
    approvalEnvelope: {
      approvalDigestSha256,
      executionBlockedUntilApproved: true as const,
      requiredApprovals: [
        "operator_explicit_stage_a_authorization",
        ...(oprAuthorized
          ? []
          : [
              "optional_opr_derived_research_signoff_or_candidate_a_only_selection",
            ]),
        ...(serperVerified ? [] : ["confirm_serper_free_tier_balance_gte_20"]),
        "accept_serper_default_unverified_device_provenance",
      ],
    },
  };
}

export function planStageAOprBulkBatches(rawUrls: readonly string[]) {
  const plan = planOpenPageRankBulkTargets(rawUrls);
  const capped = plan.uniqueRegisteredDomains.slice(0, 200);
  const overflowCount = Math.max(0, plan.uniqueRegisteredDomains.length - 200);
  const chunks: string[][] = [];
  for (let i = 0; i < capped.length; i += 100) {
    chunks.push(capped.slice(i, i + 100));
  }
  return {
    uniqueRegisteredDomains: capped,
    overflowCount,
    chunks,
    bulkRequestCount: chunks.length,
    includeHistory: false as const,
    exceedsCap: chunks.length > 2 || overflowCount > 0,
  };
}
