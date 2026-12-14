import { Lock } from "lucide-react";
import type { KeywordPlannerPatchDrafts } from "./googleAdsKeywordPlannerSettingsTypes";
import {
  CURRENCY_MODE_OPTIONS,
  EXCHANGE_RATE_PROVIDER_OPTIONS,
  GRANT_STATE_KEEP,
  GRANT_STATE_NONE,
  normalizeCurrencyMode,
  normalizeExchangeRateProvider,
} from "./googleAdsKeywordPlannerSettingsTypes";
import type { KeywordPlannerSettingsView } from "@/server/features/settings/services/GoogleAdsKeywordPlannerSettingsService";

/** Form widgets for the shared Keyword Planner settings card. Draft state
 *  lives entirely in the parent card; these are controlled components. */

type GrantOption = KeywordPlannerSettingsView["grants"][number];

export function PlannerIdentityFields(props: IdentityFieldsProps) {
  const { data, drafts } = props;
  const savedGrant = data?.grants.find(
    (g) => g.maskedGrantAccountId === data.config.grantAccountIdMasked,
  );
  const grantSelectValue = resolveGrantSelectValue(
    drafts.grantChoice,
    savedGrant,
  );
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="min-w-0">
        <label className="block py-1 text-xs font-medium text-base-content/75 leading-snug">
          Shared Research Customer ID
        </label>
        <div className="flex items-center gap-2">
          <input
            type="text"
            inputMode="numeric"
            placeholder={
              data?.config.customerIdMasked ?? "10-digit customer ID..."
            }
            className="input input-bordered input-sm flex-1 font-mono text-xs min-w-0"
            value={drafts.clearCustomerId ? "" : drafts.customerIdDraft}
            onChange={(e) =>
              props.onCustomerIdDraft(
                e.target.value.replace(/\D/g, "").slice(0, 10),
              )
            }
            disabled={drafts.clearCustomerId}
            autoComplete="off"
            data-testid="gakp-customer-id-input"
          />
          <ClearCheckbox
            checked={drafts.clearCustomerId}
            onChange={props.onClearCustomerId}
          />
        </div>
      </div>
      <div className="min-w-0">
        <label className="block py-1 text-xs font-medium text-base-content/75 leading-snug">
          Manager (login-customer-id, optional)
        </label>
        <div className="flex items-center gap-2">
          <input
            type="text"
            inputMode="numeric"
            placeholder={
              data?.config.loginCustomerIdMasked ?? "10-digit MCC id (optional)"
            }
            className="input input-bordered input-sm flex-1 font-mono text-xs min-w-0"
            value={
              drafts.clearLoginCustomerId ? "" : drafts.loginCustomerIdDraft
            }
            onChange={(e) =>
              props.onLoginCustomerIdDraft(
                e.target.value.replace(/\D/g, "").slice(0, 10),
              )
            }
            disabled={drafts.clearLoginCustomerId}
            autoComplete="off"
          />
          <ClearCheckbox
            checked={drafts.clearLoginCustomerId}
            onChange={props.onClearLoginCustomerId}
          />
        </div>
      </div>
      <div className="min-w-0">
        <label className="block py-1 text-xs font-medium text-base-content/75 leading-snug">
          OAuth Grant (read-only: 0 refreshes, 0 discovery calls)
        </label>
        <select
          className="select select-bordered select-sm w-full text-xs"
          value={grantSelectValue}
          onChange={(e) => props.onGrantChoice(e.target.value)}
          data-testid="gakp-grant-select"
        >
          <option value={GRANT_KEEP} disabled>
            — Keep saved selection —
          </option>
          <option value={GRANT_NONE}>None selected</option>
          {(data?.grants ?? []).map((grant: GrantOption) => (
            <option key={grant.grantAccountId} value={grant.grantAccountId}>
              {grant.maskedGrantAccountId} · adwords scope:{" "}
              {grant.hasAdwordsScope ? "granted" : "MISSING"} · refresh token:{" "}
              {grant.hasRefreshToken ? "present" : "absent"}
            </option>
          ))}
        </select>
      </div>
      <div className="min-w-0">
        <label className="block py-1 text-xs font-medium text-base-content/75 leading-snug">
          Research Billing Currency (never auto-fabricated)
        </label>
        <div className="flex items-center gap-2">
          <input
            type="text"
            placeholder={
              data?.config.billingCurrencyCode ?? "USD / AED / SAR / EGP"
            }
            className="input input-bordered input-sm flex-1 font-mono text-xs uppercase min-w-0"
            value={
              drafts.clearBillingCurrency ? "" : drafts.billingCurrencyDraft
            }
            onChange={(e) => props.onBillingCurrencyDraft(e.target.value)}
            disabled={drafts.clearBillingCurrency}
            autoComplete="off"
          />
          <ClearCheckbox
            checked={drafts.clearBillingCurrency}
            onChange={props.onClearBillingCurrency}
          />
        </div>
        <p className="text-[10px] text-base-content/50 mt-1">
          Hattrick&rsquo;s original billing currency (e.g. SAR) is preserved
          permanently as the SOURCE currency. Display monetary metrics
          automatically convert to the selected research target market&rsquo;s
          currency (e.g. EGP for Egypt) when a verified cached exchange rate
          exists — originals are always kept and never mutated.
        </p>
      </div>
    </div>
  );
}

const GRANT_KEEP = GRANT_STATE_KEEP;
const GRANT_NONE = GRANT_STATE_NONE;

/** Resolve which <option> the grant select displays:
 *  - a saved grant that still exists in the read-only grant list → its id;
 *  - keep-state with no saved grant → "None selected";
 *  - keep-state with a saved grant not in the list → the disambiguation option. */
function resolveGrantSelectValue(
  grantChoice: string,
  savedGrant: { grantAccountId: string } | undefined,
): string {
  if (grantChoice !== GRANT_KEEP) return grantChoice;
  if (savedGrant) return savedGrant.grantAccountId;
  return GRANT_NONE;
}

type IdentityFieldsProps = {
  data: KeywordPlannerSettingsView | undefined;
  drafts: KeywordPlannerPatchDrafts;
  onCustomerIdDraft: (value: string) => void;
  onClearCustomerId: (value: boolean) => void;
  onLoginCustomerIdDraft: (value: string) => void;
  onClearLoginCustomerId: (value: boolean) => void;
  onGrantChoice: (value: string) => void;
  onBillingCurrencyDraft: (value: string) => void;
  onClearBillingCurrency: (value: boolean) => void;
};

function ClearCheckbox(props: {
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-1 text-[10px] whitespace-nowrap">
      <input
        type="checkbox"
        className="checkbox checkbox-xs"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      Clear
    </label>
  );
}

export function PlannerAttestationSection(props: {
  cloudApiReadyRecorded: boolean;
  accessLevelRecorded: string;
  keywordPlanningPermissionRecorded: boolean;
  onCloudApiReadyRecorded: (value: boolean) => void;
  onAccessLevelRecorded: (value: string) => void;
  onKeywordPlanningPermissionRecorded: (value: boolean) => void;
}) {
  return (
    <div className="rounded-lg border border-base-200 bg-base-200/30 p-3 space-y-2">
      <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
        <Lock className="size-3.5 text-warning" />
        User-Attested Readiness (Not Live Verified)
      </h4>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label className="flex items-center gap-2 rounded border border-base-200 bg-base-100 p-2 cursor-pointer">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={props.cloudApiReadyRecorded}
            onChange={(e) => props.onCloudApiReadyRecorded(e.target.checked)}
          />
          <span className="text-[11px]">Google Cloud Ads API enabled</span>
        </label>
        <label className="flex flex-col gap-1 rounded border border-base-200 bg-base-100 p-2">
          <span className="text-[11px]">
            Recorded Ads API access level (only BASIC / STANDARD plan Keyword
            Planning)
          </span>
          <select
            className="select select-bordered select-xs"
            value={props.accessLevelRecorded}
            onChange={(e) => props.onAccessLevelRecorded(e.target.value)}
          >
            {ACCESS_LEVEL_OPTIONS.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 rounded border border-base-200 bg-base-100 p-2 cursor-pointer">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={props.keywordPlanningPermissionRecorded}
            onChange={(e) =>
              props.onKeywordPlanningPermissionRecorded(e.target.checked)
            }
          />
          <span className="text-[11px]">
            User has Keyword Planning permission on this research customer
          </span>
        </label>
      </div>
    </div>
  );
}

export const ACCESS_LEVEL_OPTIONS = [
  "UNVERIFIED",
  "EXPLORER",
  "BASIC",
  "STANDARD",
] as const;

function BudgetInput(props: {
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="min-w-0">
      <label className="block py-1 text-[11px] font-medium text-base-content/75 leading-snug">
        {props.label}
      </label>
      <input
        type="number"
        min={props.min}
        max={props.max}
        className="input input-bordered input-sm w-full text-xs"
        value={props.value}
        onChange={(e) =>
          props.onChange(
            Math.max(
              props.min,
              Math.min(props.max, Math.round(Number(e.target.value))),
            ),
          )
        }
      />
    </div>
  );
}

export function PlannerBudgetControls(props: {
  drafts: KeywordPlannerPatchDrafts;
  onDailyOperationLimit: (value: number) => void;
  onMonthlyOperationLimit: (value: number) => void;
  onMaxRequestsPerAction: (value: number) => void;
  onMaxKeywordsPerBatch: (value: number) => void;
  onCacheTtlHours: (value: number) => void;
  onRateLimitSpacingMs: (value: number) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      <BudgetInput
        label="Daily Op Limit"
        min={1}
        max={1000}
        value={props.drafts.dailyOperationLimit}
        onChange={props.onDailyOperationLimit}
      />
      <BudgetInput
        label="Monthly Op Limit"
        min={1}
        max={20000}
        value={props.drafts.monthlyOperationLimit}
        onChange={props.onMonthlyOperationLimit}
      />
      <BudgetInput
        label="Max Requests/Action"
        min={1}
        max={5}
        value={props.drafts.maxRequestsPerAction}
        onChange={props.onMaxRequestsPerAction}
      />
      <BudgetInput
        label="Keywords/Batch"
        min={1}
        max={1000}
        value={props.drafts.maxKeywordsPerBatch}
        onChange={props.onMaxKeywordsPerBatch}
      />
      <BudgetInput
        label="Cache TTL (hours)"
        min={1}
        max={720}
        value={props.drafts.cacheTtlHours}
        onChange={props.onCacheTtlHours}
      />
      <BudgetInput
        label="Dispatch Spacing (ms)"
        min={1000}
        max={60000}
        value={props.drafts.rateLimitSpacingMs}
        onChange={props.onRateLimitSpacingMs}
      />
    </div>
  );
}

/** Independent SEO currency engine controls (display-only policy). */
export function PlannerCurrencyControls(props: CurrencyControlsProps) {
  const { data, drafts } = props;
  const showCustomCurrency =
    normalizeCurrencyMode(drafts.currencyMode) === "custom";
  const provider = EXCHANGE_RATE_PROVIDER_OPTIONS.find(
    (option) =>
      option.value ===
      normalizeExchangeRateProvider(drafts.exchangeRateProvider),
  );
  return (
    <div
      className="rounded-lg border border-base-200 bg-base-200/30 p-3 space-y-3"
      data-testid="gakp-currency-controls"
    >
      <h4 className="text-xs font-bold uppercase tracking-wider text-base-content/70 flex items-center gap-1.5">
        Currency Display (independent SEO currency engine)
      </h4>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-base-content/75">
            Currency Mode
          </span>
          <select
            className="select select-bordered select-sm text-xs"
            value={normalizeCurrencyMode(drafts.currencyMode)}
            onChange={(e) => props.onCurrencyMode(e.target.value)}
            data-testid="gakp-currency-mode-select"
          >
            {CURRENCY_MODE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <span className="text-[10px] text-base-content/50">
            {data?.currencySettings?.displayCurrencyPreview ??
              "auto_market resolves per research target market (never from research language)."}
          </span>
        </label>
        <div className="flex flex-col gap-1">
          <label className="text-[11px] text-base-content/75">
            Custom Display Currency
          </label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              placeholder="e.g. EGP, KWD, JPY"
              className="input input-bordered input-sm flex-1 font-mono text-xs uppercase min-w-0"
              value={
                drafts.clearCustomDisplayCurrency
                  ? ""
                  : drafts.customDisplayCurrencyDraft
              }
              onChange={(e) =>
                props.onCustomDisplayCurrencyDraft(
                  e.target.value.toUpperCase().slice(0, 3),
                )
              }
              disabled={
                !showCustomCurrency || drafts.clearCustomDisplayCurrency
              }
              autoComplete="off"
              data-testid="gakp-custom-currency-input"
            />
            <label className="flex items-center gap-1 text-[10px] whitespace-nowrap">
              <input
                type="checkbox"
                className="checkbox checkbox-xs"
                checked={drafts.clearCustomDisplayCurrency}
                onChange={(e) =>
                  props.onClearCustomDisplayCurrency(e.target.checked)
                }
                disabled={!showCustomCurrency}
              />
              Clear
            </label>
          </div>
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-base-content/75">
            Exchange Rate Provider
          </span>
          <select
            className="select select-bordered select-sm text-xs"
            value={drafts.exchangeRateProvider}
            onChange={(e) => props.onExchangeRateProvider(e.target.value)}
            data-testid="gakp-exchange-provider-select"
          >
            {EXCHANGE_RATE_PROVIDER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          {provider?.value === "open_er_api" ? (
            <span className="text-[10px] text-base-content/50">
              Free Open Access — requires visible attribution:
              <a
                className="ml-1 link link-primary"
                href="https://www.exchangerate-api.com"
                target="_blank"
                rel="noreferrer"
              >
                Rates By Exchange Rate API
              </a>
            </span>
          ) : (
            <span className="text-[10px] text-base-content/50">
              CC0 1.0 Universal — no API key, no attribution required.
            </span>
          )}
        </label>
        <BudgetInput
          label="Exchange Rate Cache TTL (hours)"
          min={1}
          max={168}
          value={drafts.exchangeRateCacheTtlHours}
          onChange={props.onExchangeRateCacheTtlHours}
        />
      </div>
      <p className="text-[10px] text-base-content/50">
        Conversion is display-only: originals keep the provider billing currency
        permanently, live FX fetching is kill-switched
        (SEO_CURRENCY_LIVE_FETCH_ENABLED default off) and reads are strictly
        cache-first (one snapshot per provider + base currency, never per
        keyword/row/response).
      </p>
    </div>
  );
}

type CurrencyControlsProps = {
  data: KeywordPlannerSettingsView | undefined;
  drafts: KeywordPlannerPatchDrafts;
  onCurrencyMode: (value: string) => void;
  onCustomDisplayCurrencyDraft: (value: string) => void;
  onClearCustomDisplayCurrency: (value: boolean) => void;
  onExchangeRateProvider: (value: string) => void;
  onExchangeRateCacheTtlHours: (value: number) => void;
};
