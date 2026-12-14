import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { isHostedClientAuthMode } from "@/lib/auth-mode";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import { SafeExternalLink } from "@/client/components/SafeExternalLink";
import { GoogleGlyph } from "@/client/features/gsc/GoogleGlyph";
import { GSC_SELF_HOSTED_SETUP_DOCS_URL } from "@/shared/gsc";
import { formatGoogleAdsCustomerId } from "@/shared/google-ads";
import {
  disconnectGoogleAds,
  discoverGoogleAdsCustomers,
  getGoogleAdsConnectionStatus,
  selectGoogleAdsCustomer,
  testGoogleAdsConnection,
} from "@/serverFunctions/google-ads";
import { GoogleAdsAccountPicker } from "./GoogleAdsAccountPicker";
import { GoogleAdsPlannerReadinessPanel } from "./GoogleAdsPlannerReadinessPanel";
import { startGoogleAdsLink } from "./startGoogleAdsLink";
import { GoogleAdsSyncStatus } from "./GoogleAdsSyncStatus";
import type { GoogleAdsConnectionStatus } from "./googleAdsTypes";

/** Google Ads connection card: connect, pick a customer account (with
 *  expandable manager hierarchies), inspect Keyword Planner readiness, test,
 *  change and disconnect. */

export function GoogleAdsConnectionCard({ projectId }: { projectId: string }) {
  const hosted = isHostedClientAuthMode();
  const queryClient = useQueryClient();
  const [picking, setPicking] = React.useState(false);

  const connectionQuery = useQuery({
    queryKey: ["googleAdsConnection", projectId],
    queryFn: () => getGoogleAdsConnectionStatus({ data: { projectId } }),
  });
  const connection = connectionQuery.data as
    | GoogleAdsConnectionStatus
    | undefined;
  const connected = Boolean(connection?.connected);
  const selfHostedNeedsSetup =
    !hosted && connectionQuery.isSuccess && !connection?.googleOAuthConfigured;

  const adsEnabled = Boolean(
    connection?.plannerReadiness?.signals.googleAdsEnabled,
  );
  const showPicker =
    adsEnabled &&
    !connected &&
    connectionQuery.isSuccess &&
    Boolean(connection?.currentUserHasGrant) &&
    !selfHostedNeedsSetup;

  const discovery = useQuery({
    queryKey: ["googleAdsDiscovery", projectId],
    queryFn: () => discoverGoogleAdsCustomers({ data: { projectId } }),
    enabled: Boolean(adsEnabled && (showPicker || (connected && picking))),
    staleTime: 0,
  });

  const invalidate = (message: string) => {
    void queryClient.invalidateQueries({
      queryKey: ["googleAdsConnection", projectId],
    });
    void queryClient.invalidateQueries({
      predicate: (query) =>
        Array.isArray(query.queryKey) &&
        query.queryKey[1] === projectId &&
        typeof query.queryKey[0] === "string" &&
        query.queryKey[0].startsWith("googleAds"),
    });
    toast.success(message);
  };

  const select = useMutation({
    mutationFn: (value: {
      grantAccountId: string;
      customerId: string;
      loginCustomerId?: string;
    }) => selectGoogleAdsCustomer({ data: { projectId, ...value } }),
    onSuccess: () => {
      setPicking(false);
      invalidate("Google Ads account connected.");
    },
    onError: (error) => toast.error(getStandardErrorMessage(error)),
  });

  const disconnect = useMutation({
    mutationFn: () => disconnectGoogleAds({ data: { projectId } }),
    onSuccess: () => {
      setPicking(false);
      invalidate("Google Ads disconnected.");
    },
    onError: (error) => toast.error(getStandardErrorMessage(error)),
  });

  const test = useMutation({
    mutationFn: () => testGoogleAdsConnection({ data: { projectId } }),
    onSuccess: (result) => {
      if (result.ok) {
        toast.success("Google Ads connection verified.");
      } else {
        toast.error(`Connection test failed: ${result.errorClass ?? "error"}`);
      }
    },
    onError: (error) => toast.error(getStandardErrorMessage(error)),
  });

  const handleConnect = () =>
    void startGoogleAdsLink(projectId, window.location.href);

  return (
    <IntegrationCard
      status={
        connectionQuery.isLoading
          ? undefined
          : selfHostedNeedsSetup
            ? "setup_required"
            : connected
              ? "connected"
              : "disconnected"
      }
    >
      {connectionQuery.isLoading ? (
        <div className="flex items-center gap-2 text-sm text-base-content/50">
          <span className="loading loading-spinner loading-sm" />
          Checking…
        </div>
      ) : connectionQuery.isError ? (
        <div className="space-y-2">
          <p className="text-sm text-error">
            Could not load the Google Ads connection.
          </p>
          <button
            className="btn btn-outline btn-sm"
            type="button"
            onClick={() => void connectionQuery.refetch()}
          >
            Retry
          </button>
        </div>
      ) : selfHostedNeedsSetup ? (
        <SelfHostedSetupWarning />
      ) : connection?.connected && !picking ? (
        <ConnectedState
          connection={connection}
          projectId={projectId}
          testing={test.isPending}
          onTest={() => test.mutate()}
          onChange={() => setPicking(true)}
          onReconnect={handleConnect}
          onDisconnect={() => disconnect.mutate()}
          disconnecting={disconnect.isPending}
        />
      ) : showPicker || picking ? (
        <GoogleAdsAccountPicker
          projectId={projectId}
          discovery={discovery}
          onSelect={(selection) => select.mutate(selection)}
          selecting={select.isPending}
          onCancel={connected ? () => setPicking(false) : undefined}
          onConnectAnother={handleConnect}
        />
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-base-content/70">
            Connect Google Ads to see spend, clicks and conversions alongside
            your search performance. Access is read-only.
          </p>
          <button
            type="button"
            onClick={handleConnect}
            className="inline-flex items-center gap-2.5 rounded-lg border border-base-300 bg-base-100 px-4 py-2.5 text-sm font-semibold text-base-content shadow-sm transition hover:bg-base-200 hover:shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <GoogleGlyph className="size-[18px]" />
            Connect with Google
          </button>
        </div>
      )}
      {connection?.plannerReadiness ? (
        <GoogleAdsPlannerReadinessPanel
          readiness={connection.plannerReadiness}
        />
      ) : null}
    </IntegrationCard>
  );
}

// ---------------------------------------------------------------------------
// Card shell
// ---------------------------------------------------------------------------

function IntegrationCard({
  status,
  children,
}: {
  status?: "connected" | "disconnected" | "setup_required";
  children: React.ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-base-300 bg-base-100 shadow-sm">
      <div className="flex items-start justify-between gap-4 p-5 sm:p-6">
        <h2 className="text-base font-semibold leading-tight">Google Ads</h2>
        {status ? <StatusPill status={status} /> : null}
      </div>
      <div className="border-t border-base-300 p-5 sm:p-6">{children}</div>
    </div>
  );
}

function StatusPill({
  status,
}: {
  status: "connected" | "disconnected" | "setup_required";
}) {
  const connected = status === "connected";
  const setupRequired = status === "setup_required";
  return (
    <span
      className={[
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium",
        connected
          ? "border-success/30 bg-success/10 text-success"
          : setupRequired
            ? "border-warning/30 bg-warning/10 text-warning"
            : "border-base-300 bg-base-200 text-base-content/60",
      ].join(" ")}
    >
      <span
        className={[
          "size-1.5 rounded-full",
          connected
            ? "bg-success"
            : setupRequired
              ? "bg-warning"
              : "bg-base-content/40",
        ].join(" ")}
      />
      {connected
        ? "Connected"
        : setupRequired
          ? "Setup required"
          : "Not connected"}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Connected state
// ---------------------------------------------------------------------------

function ConnectedState({
  connection,
  testing,
  onTest,
  onChange,
  onReconnect,
  onDisconnect,
  disconnecting,
  projectId,
}: {
  connection: GoogleAdsConnectionStatus;
  testing: boolean;
  onTest: () => void;
  onChange: () => void;
  onReconnect: () => void;
  onDisconnect: () => void;
  disconnecting: boolean;
  projectId: string;
}) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 rounded-lg border border-base-300 bg-base-200/40 p-3.5">
        <div className="grid size-9 shrink-0 place-items-center rounded-md border border-base-300 bg-base-100">
          <GoogleGlyph className="size-[18px]" />
        </div>
        <div className="min-w-0">
          <p className="truncate font-medium text-sm">
            {connection.customerDisplayName
              ? `${connection.customerDisplayName} `
              : ""}
            <span className="font-mono text-xs text-base-content/70">
              (
              {connection.customerId
                ? formatGoogleAdsCustomerId(connection.customerId)
                : ""}
              )
            </span>
          </p>
          <p className="truncate text-xs text-base-content/55">
            {[
              connection.isTestAccount ? "Test account" : null,
              connection.currencyCode,
              connection.timeZone,
              connection.connectedByEmail
                ? `Connected by ${connection.connectedByEmail}`
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onTest}
          disabled={testing}
        >
          {testing ? "Testing…" : "Test connection"}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onChange}
        >
          Change account
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onReconnect}
        >
          Reconnect
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm text-error hover:bg-error/10"
          onClick={onDisconnect}
          disabled={disconnecting}
        >
          Disconnect
        </button>
      </div>
      <GoogleAdsSyncStatus projectId={projectId} connected={true} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Self-hosted setup warning
// ---------------------------------------------------------------------------

function SelfHostedSetupWarning() {
  return (
    <div className="alert alert-warning items-start text-sm">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <div className="space-y-1">
        <p className="font-medium">Google OAuth client not configured</p>
        <p className="text-base-content/70">
          Add your Google client ID and secret to this OpenSEO deployment before
          connecting Google Ads.
        </p>
        <SafeExternalLink
          url={GSC_SELF_HOSTED_SETUP_DOCS_URL}
          label="Open setup guide"
          className="inline-flex items-center gap-1 font-medium underline underline-offset-2"
        />
      </div>
    </div>
  );
}
