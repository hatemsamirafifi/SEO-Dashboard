/** Google Ads Keyword Planner readiness model (Phase F).
 *
 *  A deterministic, offline-only seven-state evaluator plus a read-only
 *  server loader. The model never touches the Google Ads API, never mints a
 *  token and never reads a secret value: every signal is a boolean derived
 *  from deployment configuration, the project's connection row, and the
 *  out-of-band verification records (environment flags) a self-hoster sets
 *  after checking the real prerequisites in Google's own tools.
 *
 *  State order (first unmet gate wins):
 *   1. disabled              — GOOGLE_ADS_ENABLED is false
 *   2. oauth_missing         — the Google OAuth client is not configured
 *   3. account_not_connected — no connected Ads customer for the project
 *   4. cloud_api_access_missing — Cloud-project API access not verified
 *   5. access_level_unverified  — API access level not verified as approved
 *   6. keyword_planning_permission_unverified — user role not verified
 *   7. ready                 — one manual single-batch test may proceed
 *
 *  The verification flags exist because the offline model cannot know Google
 *  Cloud-side prerequisites (API enablement, token access level, user
 *  Keyword Planning permission). They are recorded as plain environment
 *  flags by the operator once checked out-of-band; no schema migration and
 *  no live call is involved.
 *
 *  2026 access-model note: the developer-token header was sunset on
 *  2026-09-09 — API access follows the OAuth Cloud project, and the Ads
 *  client deliberately never sends a developer-token header. `hasDeveloperToken`
 *  therefore reports the Cloud-project credential surface (the configured
 *  OAuth client), not a legacy token value.
 */
import type {
  GoogleAdsPlannerMetricCapabilities,
  GoogleAdsPlannerReadiness,
  GoogleAdsPlannerReadinessSignals,
  GoogleAdsPlannerReadinessState,
} from "@/shared/google-ads";
import { getGscOAuthClientConfig } from "@/server/features/gsc/oauth-config";
import { GoogleAdsService } from "@/server/features/google-ads/services/GoogleAdsService";
import {
  getOptionalEnvValue,
  isHostedServerAuthMode,
} from "@/server/lib/runtime-env";
import { getProviderFeatureFlags } from "@/server/lib/seo-data/config";

/** Environment flags recording out-of-band (Google-tool) verification. */
const GOOGLE_ADS_CLOUD_API_ACCESS_VERIFIED_ENV =
  "GOOGLE_ADS_CLOUD_API_ACCESS_VERIFIED";
const GOOGLE_ADS_PLANNER_ACCESS_LEVEL_ENV = "GOOGLE_ADS_PLANNER_ACCESS_LEVEL";
const GOOGLE_ADS_PLANNER_PERMISSION_VERIFIED_ENV =
  "GOOGLE_ADS_PLANNER_PERMISSION_VERIFIED";

/** Access levels verified as approved for Keyword Planner research.
 *  EXPLORER is excluded: Explorer access does not clear
 *  KeywordPlanIdeaService, and a test-account-only level cannot serve a
 *  real customer account. */
const GOOGLE_ADS_PLANNER_APPROVED_ACCESS_LEVELS = new Set([
  "BASIC",
  "STANDARD",
]);

function envFlagEnabled(value: string | undefined): boolean {
  return value === "true" || value === "1";
}

/** A pure, deterministic evaluator: same signals in, same readiness out.
 *  All copy lives here so the server answer and the Settings UI render the
 *  exact same truth in every state. */
export function evaluateGoogleAdsPlannerReadiness(
  signals: GoogleAdsPlannerReadinessSignals,
): GoogleAdsPlannerReadiness {
  const resolved: GoogleAdsPlannerReadinessState = !signals.googleAdsEnabled
    ? "disabled"
    : !signals.hasOAuthClient
      ? "oauth_missing"
      : !signals.hasConnection
        ? "account_not_connected"
        : !signals.cloudApiAccessVerified
          ? "cloud_api_access_missing"
          : !signals.accessLevelVerified
            ? "access_level_unverified"
            : !signals.keywordPlanningPermissionVerified
              ? "keyword_planning_permission_unverified"
              : "ready";

  const copy = READINESS_COPY[resolved];
  return {
    readinessState: resolved,
    label: copy.label,
    summary: copy.summary,
    blockers: [...copy.blockers],
    nextSteps: [...copy.nextSteps],
    accessLevelGuidance: ACCESS_LEVEL_GUIDANCE,
    metricCapabilities: METRIC_CAPABILITIES,
    limitations: LIMITATIONS,
    signals: { ...signals },
  };
}

type ReadinessCopy = {
  label: string;
  summary: string;
  blockers: string[];
  nextSteps: string[];
};

const READINESS_COPY: Record<GoogleAdsPlannerReadinessState, ReadinessCopy> = {
  disabled: {
    label: "Google Ads integration disabled",
    summary:
      "Live Google Ads research is switched off for this deployment, so Keyword Planner cannot run. Keyword research still works through the other providers, and stored Ads observations keep serving with no fetches.",
    blockers: ["The Google Ads feature flag (GOOGLE_ADS_ENABLED) is false."],
    nextSteps: [
      "Set GOOGLE_ADS_ENABLED=true on the server to enable Keyword Planner flows.",
      "Existing stored Keyword Planner observations remain readable regardless of this flag.",
    ],
  },
  oauth_missing: {
    label: "Google OAuth client not configured",
    summary:
      "No Google OAuth client is configured on this deployment, so there is no credential surface through which a Google Ads account could be connected.",
    blockers: [
      "The deployment has no Google OAuth client (self-hosted deployments need a client ID and secret for the connecting Google account).",
    ],
    nextSteps: [
      "Self-hosted: add the Google OAuth client ID and secret, then reconnect the Ads account from Settings.",
      "Hosted: contact the hosting operator to complete the Google OAuth setup.",
    ],
  },
  account_not_connected: {
    label: "No Google Ads account connected",
    summary:
      "Google Ads is enabled and the OAuth client is configured, but this project has no connected Ads customer account, so the Keyword Planner has nothing to ask.",
    blockers: [
      "This project has no connected Google Ads customer account (google_ads_connections).",
    ],
    nextSteps: [
      "Connect the Google Ads account in the Google Ads settings card and select the serving customer.",
      "Keyword Planner readiness continues from here once the customer is selected.",
    ],
  },
  cloud_api_access_missing: {
    label: "Google Cloud API access not verified",
    summary:
      "An Ads account is connected, but Google Cloud API access has not been verified: the OAuth Cloud project may lack Google Ads API enablement, or access was reported restricted. No live planner call is possible until this is checked.",
    blockers: [
      "Cloud-project Google Ads API enablement has not been verified for the OAuth project backing this connection.",
    ],
    nextSteps: [
      "In Google Cloud, enable the Google Ads API on the OAuth project and confirm it is not restricted.",
      "After verifying, record GOOGLE_ADS_CLOUD_API_ACCESS_VERIFIED=true so this model advances.",
      "See docs/google-ads/minimal-live-validation-plan.md for the one-call verification that must follow.",
    ],
  },
  access_level_unverified: {
    label: "Google Ads access level not verified",
    summary:
      "Cloud API access was verified, but the account's Ads API access level has not been recorded as approved. Explorer access cannot call the Keyword Planner, so the level must be checked before any planner call.",
    blockers: [
      "The Google Ads API access level (Test / Explorer / Basic / Standard) has not been verified and recorded.",
    ],
    nextSteps: [
      "Check the Cloud project's Google Ads API access level in Google Cloud Console (Google Ads API Overview; legacy API Center developer-token access was sunset on 2026-09-09).",
      "Record it with GOOGLE_ADS_PLANNER_ACCESS_LEVEL=BASIC (or STANDARD) once approved.",
    ],
  },
  keyword_planning_permission_unverified: {
    label: "Keyword planning permission not verified",
    summary:
      "The account's access level is approved, but the connected Google user's Keyword Planning permission on the selected customer has not been verified. The planner answers only for users whose role covers it.",
    blockers: [
      "The connected user's role on the selected customer (or on the manager used as login customer) has not been verified as covering Keyword Planning.",
    ],
    nextSteps: [
      "Verify the connected Google user is added to the Ads customer with a role that includes Keyword Planning.",
      "After verifying once, record GOOGLE_ADS_PLANNER_PERMISSION_VERIFIED=true.",
    ],
  },
  ready: {
    label: "Ready for Keyword Planner",
    summary:
      "Every offline and configuration gate is satisfied: Google Ads is enabled, the OAuth client and the Ads customer account are connected, and Cloud API access, access level and Keyword Planning permission are recorded as verified. One manual single-batch planner call may now validate the flow.",
    blockers: [],
    nextSteps: [
      "Run the minimal single-batch validation described in docs/google-ads/minimal-live-validation-plan.md (one historical-metrics request, four keywords).",
    ],
  },
};

const ACCESS_LEVEL_GUIDANCE =
  "Google Ads API access levels, in rising order: Test (only non-spendable test accounts — planner data from a test account is not usable for real-market research), Explorer (cannot call the Keyword Planner at all), Basic (Keyword Planner allowed with modest daily quotas — sufficient for occasional internal research), Standard (Keyword Planner allowed with higher quotas — recommended only if research runs at scale). Using the API to serve customers who lack their own Google Ads accounts is not permitted by Google; internal SEO research for your own accounts from a properly connected account is the permissible use this project stays within. No specific volume or quota is promised by this guidance — check the API Center for live numbers.";

const METRIC_CAPABILITIES: GoogleAdsPlannerMetricCapabilities = {
  avgMonthlySearches:
    "Average monthly searches for the canonical keyword group over the requested history window (12 months when not windowed explicitly).",
  monthlySearchVolumes:
    "An explicit month-by-month search-volume array; up to 48 months when the request carries a yearMonthRange. A month Google has no data for stays null — a missing month is never zero.",
  maxMonthlyHistoryMonths: 48,
  competition:
    "The advertising competition level (LOW / MEDIUM / HIGH) of search-ad placement.",
  competitionIndex:
    "The advertising competition index (0-100). This is ad-slot competition, NOT organic keyword difficulty.",
  topOfPageBids:
    "Low (20th percentile) and high (80th percentile) top-of-page bid estimates, in micros of the account currency.",
  averageCpc:
    "Average cost per click, returned only when the request sets includeAverageCpc. A cost estimate, never the bid range, and in account-currency micros.",
  closeVariantSemantics:
    "Google reports one estimate per group of close variants: the canonical keyword carries the shared number and close variants are members of that group. A variant's number is never presented as its own unique volume.",
  networks: ["GOOGLE_SEARCH", "GOOGLE_SEARCH_AND_PARTNERS"],
};

const LIMITATIONS = [
  "Keyword Planner numbers are advertising demand estimates from the connected account — never organic traffic measurements, and never a mix with organic providers' volumes.",
  "Advertising competition is not organic keyword difficulty: the two are exposed separately and never substituted.",
  "Close variants share one canonical estimate (sharedEstimate); grouped monthly searches are never re-labeled as per-variant unique volumes.",
  "Money leaves the planner in account-currency micros with the currency attached; it is never assumed to be USD.",
  "The historical-metrics contract has no paging, so one request answers the whole keyword batch — and this offline readiness model executes zero requests itself.",
  "Cloud API enablement, access level and user permission are verified out-of-band in Google's tools; this model reads the recorded verification, never a live promise.",
];

export type GoogleAdsPlannerReadinessInput = {
  organizationId: string;
  projectId: string;
  /** Preloaded connection presence, when caller already queried it. */
  hasConnection?: boolean;
};

/** Read-only server loader for one project's planner readiness. Database and
 *  environment reads only: it never calls the Google Ads API, never performs
 *  an OAuth token exchange, and never exposes a secret value. */
export async function getGoogleAdsPlannerReadinessForProject(
  input: GoogleAdsPlannerReadinessInput,
): Promise<GoogleAdsPlannerReadiness> {
  const [flags, oauthConfig, hosted, connection, accessLevel] =
    await Promise.all([
      getProviderFeatureFlags(),
      getGscOAuthClientConfig(),
      isHostedServerAuthMode(),
      input.hasConnection !== undefined
        ? Promise.resolve(null)
        : GoogleAdsService.getConnection(input.projectId, input.organizationId),
      getOptionalEnvValue(GOOGLE_ADS_PLANNER_ACCESS_LEVEL_ENV),
    ]);

  return evaluateGoogleAdsPlannerReadiness({
    googleAdsEnabled: flags.googleAdsEnabled,
    // Hosted deployments carry the OAuth client server-side; self-hosted must
    // configure it explicitly. Same rule the connection card applies.
    hasOAuthClient: hosted || oauthConfig !== null,
    // The legacy developer token is sunset: the credential surface is the
    // configured Cloud-project OAuth client. A token value is never stored.
    hasDeveloperToken: oauthConfig !== null,
    hasConnection: input.hasConnection ?? connection !== null,
    cloudApiAccessVerified: envFlagEnabled(
      await getOptionalEnvValue(GOOGLE_ADS_CLOUD_API_ACCESS_VERIFIED_ENV),
    ),
    accessLevelVerified:
      accessLevel !== undefined &&
      GOOGLE_ADS_PLANNER_APPROVED_ACCESS_LEVELS.has(
        accessLevel.trim().toUpperCase(),
      ),
    keywordPlanningPermissionVerified: envFlagEnabled(
      await getOptionalEnvValue(GOOGLE_ADS_PLANNER_PERMISSION_VERIFIED_ENV),
    ),
  });
}
