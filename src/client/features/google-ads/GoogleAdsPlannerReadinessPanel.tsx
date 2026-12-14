import type {
  GoogleAdsPlannerReadiness,
  GoogleAdsPlannerReadinessState,
} from "@/shared/google-ads";

const STATE_BADGE_CLASS: Record<GoogleAdsPlannerReadinessState, string> = {
  disabled: "badge-ghost",
  oauth_missing: "badge-warning",
  account_not_connected: "badge-warning",
  cloud_api_access_missing: "badge-warning",
  access_level_unverified: "badge-warning",
  keyword_planning_permission_unverified: "badge-warning",
  ready: "badge-success",
};

const SIGNAL_ROWS: Array<{
  key: keyof GoogleAdsPlannerReadiness["signals"];
  label: string;
}> = [
  { key: "googleAdsEnabled", label: "GOOGLE_ADS_ENABLED flag" },
  { key: "hasOAuthClient", label: "Google OAuth client" },
  { key: "hasConnection", label: "Connected customer account" },
  { key: "cloudApiAccessVerified", label: "Cloud API access verified" },
  {
    key: "accessLevelVerified",
    label: "Approved access level (Basic/Standard)",
  },
  {
    key: "keywordPlanningPermissionVerified",
    label: "Keyword Planning role verified",
  },
];

/** Read-only Keyword Planner readiness panel (0 external requests, no secrets). */
export function GoogleAdsPlannerReadinessPanel({
  readiness,
}: {
  readiness: GoogleAdsPlannerReadiness;
}) {
  const badgeClass = STATE_BADGE_CLASS[readiness.readinessState];

  return (
    <div
      dir="auto"
      className="mt-4 space-y-3 rounded-lg border border-base-300 bg-base-200/40 p-3.5 text-start"
      data-testid="google-ads-planner-readiness"
      data-readiness-state={readiness.readinessState}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-base-content/70">
          Keyword Planner Readiness
        </span>
        <span
          className={`badge badge-sm ${badgeClass}`}
          data-testid="google-ads-planner-state-badge"
        >
          {readiness.label}
        </span>
      </div>

      <p className="text-xs text-base-content/80">{readiness.summary}</p>

      {readiness.blockers.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-semibold text-warning">Blockers</div>
          <ul className="ms-4 list-disc space-y-0.5 text-xs text-base-content/75">
            {readiness.blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        </div>
      )}

      {readiness.nextSteps.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-semibold text-base-content/70">
            Next Steps
          </div>
          <ul className="ms-4 list-disc space-y-0.5 text-xs text-base-content/75">
            {readiness.nextSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </div>
      )}

      <details className="rounded border border-base-300/70 bg-base-100/70 p-2.5 text-xs">
        <summary className="cursor-pointer select-none font-medium text-base-content/80">
          Planner Capabilities, Access Model &amp; Limitations
        </summary>
        <div className="mt-2 space-y-2.5 text-base-content/75">
          <div>
            <div className="font-semibold text-base-content">Gate Signals</div>
            <ul className="mt-1 grid gap-1 sm:grid-cols-2">
              {SIGNAL_ROWS.map(({ key, label }) => {
                const ok = readiness.signals[key];
                return (
                  <li
                    key={key}
                    className="flex items-center gap-1.5 text-[11px]"
                  >
                    <span
                      className={`badge badge-xs ${ok ? "badge-success" : "badge-ghost"}`}
                    >
                      {ok ? "OK" : "Unset"}
                    </span>
                    <span>{label}</span>
                  </li>
                );
              })}
            </ul>
          </div>

          <div>
            <div className="font-semibold text-base-content">
              Access Levels &amp; Permissible Use
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed">
              {readiness.accessLevelGuidance}
            </p>
          </div>

          <div>
            <div className="font-semibold text-base-content">
              Historical Metrics Capabilities
            </div>
            <ul className="ms-4 mt-1 list-disc space-y-0.5 text-[11px]">
              <li>{readiness.metricCapabilities.avgMonthlySearches}</li>
              <li>{readiness.metricCapabilities.monthlySearchVolumes}</li>
              <li>{readiness.metricCapabilities.competitionIndex}</li>
              <li>{readiness.metricCapabilities.topOfPageBids}</li>
              <li>{readiness.metricCapabilities.averageCpc}</li>
              <li>{readiness.metricCapabilities.closeVariantSemantics}</li>
            </ul>
          </div>

          <div>
            <div className="font-semibold text-base-content">Limitations</div>
            <ul className="ms-4 mt-1 list-disc space-y-0.5 text-[11px]">
              {readiness.limitations.map((limitation) => (
                <li key={limitation}>{limitation}</li>
              ))}
            </ul>
          </div>
        </div>
      </details>
    </div>
  );
}
