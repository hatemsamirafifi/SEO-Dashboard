import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  getOpenPageRankSettingsFn,
  removeOpenPageRankSettingsFn,
  saveOpenPageRankSettingsFn,
  testOpenPageRankConnectionFn,
  type OpenPageRankConnectionTestResult,
} from "@/serverFunctions/openPageRankSettings";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import type { OpenPageRankCachePolicy } from "@/server/lib/openpagerank/types";
import {
  OpenPageRankActionButtons,
  OpenPageRankCardHeader,
  OpenPageRankCredentialsFields,
  OpenPageRankPolicyToggles,
  OpenPageRankTestResultAlert,
  OpenPageRankUsageSummary,
} from "./OpenPageRankSettingsParts";

export function OpenPageRankSettingsCard({
  projectId,
}: {
  projectId?: string;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["openPageRankSettings", projectId ?? null];
  const query = useQuery({
    queryKey,
    queryFn: () => getOpenPageRankSettingsFn({ data: { projectId } }),
  });

  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [allowPaidPlans, setAllowPaidPlans] = useState(false);
  const [monthlyBudget, setMonthlyBudget] = useState(5000);
  const [maxDomainsPerOp, setMaxDomainsPerOp] = useState(100);
  const [cachePolicy, setCachePolicy] =
    useState<OpenPageRankCachePolicy>("request_scoped");
  const [allowExternalAi, setAllowExternalAi] = useState(false);
  const [testResult, setTestResult] =
    useState<OpenPageRankConnectionTestResult | null>(null);

  useEffect(() => {
    if (!query.data) return;
    const s = query.data.settings;
    setEnabled(s.enabled);
    setAllowPaidPlans(s.allowPaidPlans);
    setMonthlyBudget(s.monthlyDomainBudget);
    setMaxDomainsPerOp(s.maxDomainsPerOperation);
    setCachePolicy(s.cachePolicy);
    setAllowExternalAi(s.allowExternalAiTransmission);
    setApiKey("");
  }, [query.data]);

  const save = useMutation({
    mutationFn: () =>
      saveOpenPageRankSettingsFn({
        data: {
          projectId,
          patch: {
            apiKey: apiKey.trim() || undefined,
            enabled,
            allowPaidPlans,
            monthlyDomainBudget: Math.max(0, monthlyBudget),
            maxDomainsPerOperation: Math.min(100, Math.max(1, maxDomainsPerOp)),
            cachePolicy,
            allowExternalAiTransmission: allowExternalAi,
          },
        },
      }),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKey, next);
      setApiKey("");
      toast.success("Open Page Rank settings saved.");
    },
    onError: (err) => {
      toast.error(getStandardErrorMessage(err));
    },
  });

  const remove = useMutation({
    mutationFn: () => removeOpenPageRankSettingsFn({ data: { projectId } }),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKey, next);
      setApiKey("");
      setTestResult(null);
      toast.success("Open Page Rank saved settings cleared.");
    },
    onError: (err) => {
      toast.error(getStandardErrorMessage(err));
    },
  });

  const testConn = useMutation({
    mutationFn: () =>
      testOpenPageRankConnectionFn({
        data: { projectId, apiKey: apiKey.trim() || undefined },
      }),
    onSuccess: (res) => {
      setTestResult(res);
      void queryClient.invalidateQueries({ queryKey });
      if (res.ok)
        toast.success("Open Page Rank connection verified (0 domains spent).");
      else toast.error(res.message);
    },
    onError: (err) => {
      toast.error(getStandardErrorMessage(err));
    },
  });

  const view = query.data;
  const usage = testResult?.usage ?? view?.settings.lastUsageSnapshot ?? null;
  const asOf = testResult?.asOf ?? view?.settings.lastHealthAsOf ?? null;

  return (
    <div
      className="card bg-base-100 border border-base-300"
      data-testid="openpagerank-settings-card"
    >
      <div className="card-body p-4 space-y-3 text-sm">
        <OpenPageRankCardHeader
          view={view}
          enabled={enabled}
          onEnabledChange={setEnabled}
        />

        <OpenPageRankCredentialsFields
          view={view}
          apiKey={apiKey}
          onApiKeyChange={setApiKey}
          cachePolicy={cachePolicy}
          onCachePolicyChange={setCachePolicy}
          monthlyBudget={monthlyBudget}
          onMonthlyBudgetChange={setMonthlyBudget}
          maxDomainsPerOp={maxDomainsPerOp}
          onMaxDomainsPerOpChange={setMaxDomainsPerOp}
        />

        <OpenPageRankUsageSummary view={view} usage={usage} asOf={asOf} />

        <OpenPageRankPolicyToggles
          allowPaidPlans={allowPaidPlans}
          onAllowPaidPlansChange={setAllowPaidPlans}
          allowExternalAi={allowExternalAi}
          onAllowExternalAiChange={setAllowExternalAi}
        />

        <OpenPageRankTestResultAlert
          testResult={testResult}
          lastTestError={view?.settings.lastTestError}
        />

        <OpenPageRankActionButtons
          savePending={save.isPending}
          testPending={testConn.isPending}
          removePending={remove.isPending}
          canRemove={
            view?.source === "project" || view?.source === "organization"
          }
          onSave={() => save.mutate()}
          onTestConnection={() => testConn.mutate()}
          onRemove={() => remove.mutate()}
        />
      </div>
    </div>
  );
}
