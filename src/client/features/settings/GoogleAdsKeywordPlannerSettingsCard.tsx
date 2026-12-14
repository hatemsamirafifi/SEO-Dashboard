import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import {
  getGoogleAdsKeywordPlannerSettings,
  saveGoogleAdsKeywordPlannerSettingsFn,
  verifyGoogleAdsKeywordPlannerConnectionFn,
} from "@/serverFunctions/googleAdsKeywordPlannerSettings";
import {
  buildKeywordPlannerSettingsPatch,
  canVerifyKeywordPlannerConnection,
  GRANT_STATE_KEEP,
  type KeywordPlannerPatchDrafts,
} from "./googleAdsKeywordPlannerSettingsTypes";
import type { KeywordPlannerSettingsView } from "@/server/features/settings/services/GoogleAdsKeywordPlannerSettingsService";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import {
  PlannerActionBar,
  PlannerCurrencyStatusPanel,
  PlannerEnvBadge,
  PlannerOperationsPanel,
  PlannerReadinessBlockers,
  PlannerUsageHistory,
  PlannerValidationStatus,
  PlannerVerificationResultPanel,
} from "./GoogleAdsKeywordPlannerSettingsParts";
import {
  PlannerAttestationSection,
  PlannerBudgetControls,
  PlannerCurrencyControls,
  PlannerIdentityFields,
} from "./GoogleAdsKeywordPlannerSettingsForm";

function toDrafts(
  data: KeywordPlannerSettingsView | undefined,
): KeywordPlannerPatchDrafts {
  return {
    enabled: data?.enabled ?? false,
    cloudApiReadyRecorded: data?.config.cloudApiReadyRecorded ?? false,
    accessLevelRecorded: data?.config.accessLevelRecorded ?? "UNVERIFIED",
    keywordPlanningPermissionRecorded:
      data?.config.keywordPlanningPermissionRecorded ?? false,
    dailyOperationLimit: data?.config.dailyOperationLimit ?? 1,
    monthlyOperationLimit: data?.config.monthlyOperationLimit ?? 10,
    maxRequestsPerAction: data?.config.maxRequestsPerAction ?? 1,
    maxKeywordsPerBatch: data?.config.maxKeywordsPerBatch ?? 20,
    cacheTtlHours: Math.max(
      1,
      Math.round((data?.config.cacheTtlSeconds ?? 7 * 86400) / 3600),
    ),
    rateLimitSpacingMs: data?.config.rateLimitSpacingMs ?? 2000,
    currencyMode: data?.currencySettings?.currencyMode ?? "auto_market",
    customDisplayCurrencyDraft:
      data?.currencySettings?.customDisplayCurrency ?? "",
    clearCustomDisplayCurrency: false,
    exchangeRateProvider:
      data?.currencySettings?.exchangeRateProvider ??
      "fawazahmed0_exchange_api",
    exchangeRateCacheTtlHours: Math.max(
      1,
      Math.round(
        (data?.currencySettings?.exchangeRateCacheTtlSeconds ?? 86400) / 3600,
      ),
    ),
    customerIdDraft: "",
    clearCustomerId: false,
    loginCustomerIdDraft: "",
    clearLoginCustomerId: false,
    grantChoice: GRANT_STATE_KEEP,
    billingCurrencyDraft: data?.config.billingCurrencyCode ?? "",
    clearBillingCurrency: false,
  };
}

export function GoogleAdsKeywordPlannerSettingsCard() {
  const queryClient = useQueryClient();
  const queryKey = ["googleAdsKeywordPlannerSettings"];
  const query = useQuery({
    queryKey,
    queryFn: () => getGoogleAdsKeywordPlannerSettings({ data: {} }),
  });
  const [drafts, setDrafts] = useState<KeywordPlannerPatchDrafts>(() =>
    toDrafts(undefined),
  );

  useEffect(() => {
    if (!query.data) return;
    const savedGrant = query.data.grants.find(
      (grant) =>
        grant.maskedGrantAccountId === query.data?.config.grantAccountIdMasked,
    );
    const next = toDrafts(query.data);
    // Only the grant select restores a saved selection from the grant list;
    // masked credentials are never prefilled into editable inputs.
    if (savedGrant) next.grantChoice = savedGrant.grantAccountId;
    setDrafts(next);
  }, [query.data]);

  const save = useMutation({
    mutationFn: (
      patch: KeywordPlannerPatchDrafts extends never
        ? never
        : Parameters<typeof saveGoogleAdsKeywordPlannerSettingsFn>[0]["data"],
    ) => saveGoogleAdsKeywordPlannerSettingsFn({ data: patch }),
    onSuccess: async () => {
      toast.success("Google Ads Keyword Planner settings saved");
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) =>
      toast.error(
        getStandardErrorMessage(err, "Failed to save Keyword Planner settings"),
      ),
  });

  const verify = useMutation({
    mutationFn: () => verifyGoogleAdsKeywordPlannerConnectionFn({ data: {} }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) =>
      toast.error(
        getStandardErrorMessage(err, "Keyword Planner verification failed"),
      ),
  });

  const data = query.data;
  const patch = (update: Partial<KeywordPlannerPatchDrafts>) =>
    setDrafts((prev) => ({ ...prev, ...update }));

  function handleSave(): void {
    const built = buildKeywordPlannerSettingsPatch(drafts);
    if (built.error || !built.patch) {
      toast.error(built.error ?? "Invalid Keyword Planner settings.");
      return;
    }
    save.mutate(built.patch);
  }

  if (query.isPending) {
    return (
      <div className="rounded-box border border-base-300 p-6 flex justify-center">
        <span className="loading loading-spinner loading-md text-primary" />
      </div>
    );
  }

  return (
    <div
      dir="auto"
      className="rounded-box border border-base-300 bg-base-100 p-4 sm:p-5 space-y-5 shadow-sm min-w-0"
      data-testid="google-ads-keyword-planner-settings-card"
    >
      <PlannerHeader
        drafts={drafts}
        data={data}
        onToggle={(value) => patch({ enabled: value })}
      />
      <PlannerIdentityFields
        data={data}
        drafts={drafts}
        onCustomerIdDraft={(customerIdDraft) => patch({ customerIdDraft })}
        onClearCustomerId={(clearCustomerId) => patch({ clearCustomerId })}
        onLoginCustomerIdDraft={(loginCustomerIdDraft) =>
          patch({ loginCustomerIdDraft })
        }
        onClearLoginCustomerId={(clearLoginCustomerId) =>
          patch({ clearLoginCustomerId })
        }
        onGrantChoice={(grantChoice) => patch({ grantChoice })}
        onBillingCurrencyDraft={(billingCurrencyDraft) =>
          patch({ billingCurrencyDraft })
        }
        onClearBillingCurrency={(clearBillingCurrency) =>
          patch({ clearBillingCurrency })
        }
      />
      <PlannerAttestationSection
        cloudApiReadyRecorded={drafts.cloudApiReadyRecorded}
        accessLevelRecorded={drafts.accessLevelRecorded}
        keywordPlanningPermissionRecorded={
          drafts.keywordPlanningPermissionRecorded
        }
        onCloudApiReadyRecorded={(cloudApiReadyRecorded) =>
          patch({ cloudApiReadyRecorded })
        }
        onAccessLevelRecorded={(accessLevelRecorded) =>
          patch({ accessLevelRecorded })
        }
        onKeywordPlanningPermissionRecorded={(
          keywordPlanningPermissionRecorded,
        ) => patch({ keywordPlanningPermissionRecorded })}
      />
      <PlannerBudgetControls
        drafts={drafts}
        onDailyOperationLimit={(dailyOperationLimit) =>
          patch({ dailyOperationLimit })
        }
        onMonthlyOperationLimit={(monthlyOperationLimit) =>
          patch({ monthlyOperationLimit })
        }
        onMaxRequestsPerAction={(maxRequestsPerAction) =>
          patch({ maxRequestsPerAction })
        }
        onMaxKeywordsPerBatch={(maxKeywordsPerBatch) =>
          patch({ maxKeywordsPerBatch })
        }
        onCacheTtlHours={(cacheTtlHours) => patch({ cacheTtlHours })}
        onRateLimitSpacingMs={(rateLimitSpacingMs) =>
          patch({ rateLimitSpacingMs })
        }
      />
      <PlannerCurrencyControls
        data={data}
        drafts={drafts}
        onCurrencyMode={(currencyMode) => patch({ currencyMode })}
        onCustomDisplayCurrencyDraft={(customDisplayCurrencyDraft) =>
          patch({ customDisplayCurrencyDraft })
        }
        onClearCustomDisplayCurrency={(clearCustomDisplayCurrency) =>
          patch({ clearCustomDisplayCurrency })
        }
        onExchangeRateProvider={(exchangeRateProvider) =>
          patch({ exchangeRateProvider })
        }
        onExchangeRateCacheTtlHours={(exchangeRateCacheTtlHours) =>
          patch({ exchangeRateCacheTtlHours })
        }
      />
      <PlannerCurrencyStatusPanel
        currencySettings={data?.currencySettings ?? null}
        exchangeRateStatus={data?.exchangeRateStatus ?? null}
      />
      <PlannerReadinessBlockers
        readinessBlockers={data?.readinessBlockers ?? []}
      />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <PlannerOperationsPanel
          spend={data?.spend ?? null}
          cloudProjectSpend={data?.cloudProjectSpend ?? null}
          cloudProjectQuotaNote={data?.cloudProjectQuotaNote ?? ""}
        />
        <div className="rounded-lg border border-base-200 bg-base-200/40 p-3 space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
            <BadgeCheck className="size-3.5 text-primary" />
            Durable Accounting &amp; Validation Status
          </h4>
          <PlannerValidationStatus
            status={data?.config.lastValidationStatus ?? "never"}
            at={data?.config.lastValidatedAt ?? null}
            summary={data?.config.lastValidationSummary ?? null}
          />
          <PlannerUsageHistory events={data?.usageEvents ?? []} />
        </div>
      </div>
      <PlannerActionBar
        canVerify={canVerifyKeywordPlannerConnection({
          envEnabled: data?.envEnabled,
          enabled: data?.enabled,
          customerIdMasked: data?.config.customerIdMasked,
          grantAccountIdMasked: data?.config.grantAccountIdMasked,
        })}
        verifyPending={verify.isPending}
        savePending={save.isPending}
        onVerify={() => verify.mutate()}
        onSave={handleSave}
      />
      <div
        className="flex items-center gap-2 text-[11px] text-base-content/50"
        data-testid="gakp-zero-call-note"
      >
        <ShieldCheck className="size-3.5" />
        The settings view itself issues zero external Google/OAuth calls; only
        the explicit &ldquo;Verify Connection&rdquo; action can dispatch a
        single read-only API query.
      </div>
      <PlannerVerificationResultPanel result={verify.data ?? null} />
    </div>
  );
}

function PlannerHeader(props: {
  drafts: KeywordPlannerPatchDrafts;
  data?: KeywordPlannerSettingsView;
  onToggle: (value: boolean) => void;
}) {
  return (
    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b border-base-200 pb-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-lg font-bold">
            Google Ads Keyword Planner (Shared SEO Provider)
          </h3>
          <span
            className="badge badge-sm badge-outline"
            title="Organization-wide shared research account. Individual projects like SMS do NOT need a project-level Google Ads advertising connection; legacy Google Ads campaign analytics settings remain separate and untouched."
          >
            Organization-wide shared
          </span>
          <PlannerEnvBadge envEnabled={props.data?.envEnabled} />
          <span
            className={`badge badge-sm ${props.data?.effectiveEnabled ? "badge-success" : "badge-ghost"}`}
            data-testid="gakp-effective-badge"
          >
            {props.data?.effectiveEnabled ? "Active" : "Disabled"}
          </span>
        </div>
        <p className="mt-1 text-xs text-base-content/70">
          Organization-scoped historical Keyword Planner metrics (Search Volume,
          Average CPC, monthly trends) for Unified Keyword Research — fully
          isolated from the legacy per-project Google Ads connection.
        </p>
      </div>
      <label className="label cursor-pointer gap-2 shrink-0">
        <span className="text-sm font-medium">Enable Provider</span>
        <input
          type="checkbox"
          className="toggle toggle-primary toggle-sm"
          checked={props.drafts.enabled}
          onChange={(e) => props.onToggle(e.target.checked)}
          aria-label="Enable shared Google Ads Keyword Planner"
          data-testid="gakp-enabled-toggle"
        />
      </label>
    </div>
  );
}
