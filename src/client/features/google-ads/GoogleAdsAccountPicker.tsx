import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown } from "lucide-react";
import { formatGoogleAdsCustomerId } from "@/shared/google-ads";
import { listGoogleAdsManagerChildren } from "@/serverFunctions/google-ads";
import type {
  GoogleAdsDiscoveredCustomer,
  GoogleAdsDiscoveryResponse,
} from "./googleAdsTypes";

/** Account picker extracted from the connection card (keeps every file under
 *  the 400-line lint budget): grant list with expandable manager hierarchies
 *  and customer selection. */

export type PickerSelection = {
  grantAccountId: string;
  customerId: string;
  loginCustomerId?: string;
};

export type DiscoveryQuery = {
  data?: GoogleAdsDiscoveryResponse;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  refetch: () => void;
};

export function GoogleAdsAccountPicker({
  projectId,
  discovery,
  onSelect,
  selecting,
  onCancel,
  onConnectAnother,
}: {
  projectId: string;
  discovery: DiscoveryQuery;
  onSelect: (selection: PickerSelection) => void;
  selecting: boolean;
  onCancel?: () => void;
  onConnectAnother: () => void;
}) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-base-content/70">
        Select a Google Ads customer account. Manager accounts expand to pick a
        child account.
      </p>
      {discovery.isLoading ? (
        <div className="flex items-center gap-2 text-sm text-base-content/50">
          <span className="loading loading-spinner loading-sm" />
          Loading accounts…
        </div>
      ) : discovery.isError ? (
        <div className="space-y-2">
          <p className="text-sm text-error">
            Could not load accessible accounts.
          </p>
          <button
            className="btn btn-outline btn-sm"
            type="button"
            onClick={() => discovery.refetch()}
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {discovery.data?.grants.map((grant) => (
            <div key={grant.grantAccountId} className="space-y-2">
              <p className="text-xs text-base-content/50">
                Grant {formatGoogleAdsCustomerId(grant.grantAccountId)}
              </p>
              {grant.failure ? (
                <div className="alert alert-warning items-start justify-between py-2 text-xs">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    <div>
                      <p className="font-semibold">
                        This Google account could not be probed:{" "}
                        {grant.failure.errorClass}
                      </p>
                      {grant.failure.message ? (
                        <p className="mt-0.5 text-base-content/70">
                          {grant.failure.message}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <button
                    className="btn btn-outline btn-xs shrink-0"
                    type="button"
                    onClick={() => {
                      discovery.refetch();
                    }}
                    disabled={discovery.isFetching}
                  >
                    {discovery.isFetching ? "Retrying…" : "Retry"}
                  </button>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {grant.customers.length === 0 ? (
                    <p className="text-sm text-base-content/60">
                      No accessible accounts for this grant.
                    </p>
                  ) : (
                    grant.customers.map((customer) => (
                      <CustomerRow
                        key={customer.customerId}
                        projectId={projectId}
                        grantAccountId={grant.grantAccountId}
                        customer={customer}
                        selecting={selecting}
                        onSelect={onSelect}
                      />
                    ))
                  )}
                </div>
              )}
            </div>
          ))}
          {discovery.data?.partial ? (
            <p className="text-xs text-warning">
              Some accounts may be missing: the reach of this account list was
              capped or one Google account could not be probed.
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            <button
              className="btn btn-outline btn-sm"
              type="button"
              onClick={onConnectAnother}
            >
              Connect another account
            </button>
            {onCancel ? (
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                onClick={onCancel}
              >
                Cancel
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

function CustomerRow({
  projectId,
  grantAccountId,
  customer,
  selecting,
  onSelect,
}: {
  projectId: string;
  grantAccountId: string;
  customer: GoogleAdsDiscoveredCustomer;
  selecting: boolean;
  onSelect: (selection: PickerSelection) => void;
}) {
  if (customer.manager) {
    return (
      <ManagerCustomer
        projectId={projectId}
        grantAccountId={grantAccountId}
        customer={customer}
        selecting={selecting}
        onSelect={onSelect}
      />
    );
  }
  return (
    <button
      type="button"
      disabled={selecting}
      onClick={() =>
        onSelect({
          grantAccountId,
          customerId: customer.customerId,
        })
      }
      className="flex w-full items-center justify-between gap-3 rounded-lg border border-base-300 bg-base-100 px-3.5 py-2.5 text-left text-sm transition hover:bg-base-200"
    >
      <span className="truncate">
        {customer.displayName ?? customer.customerId}{" "}
        <span className="font-mono text-xs text-base-content/60">
          ({customer.formattedId})
        </span>
      </span>
      <span className="flex shrink-0 gap-1">
        <AccountChips customer={customer} />
      </span>
    </button>
  );
}

function AccountChips({ customer }: { customer: GoogleAdsDiscoveredCustomer }) {
  return (
    <>
      {customer.manager ? (
        <span className="badge badge-ghost badge-sm">Manager</span>
      ) : null}
      {customer.isTestAccount ? (
        <span className="badge badge-warning badge-sm">Test account</span>
      ) : null}
      {customer.currencyCode ? (
        <span className="badge badge-ghost badge-sm">
          {customer.currencyCode}
        </span>
      ) : null}
    </>
  );
}

function ManagerCustomer({
  projectId,
  grantAccountId,
  customer,
  selecting,
  onSelect,
}: {
  projectId: string;
  grantAccountId: string;
  customer: GoogleAdsDiscoveredCustomer;
  selecting: boolean;
  onSelect: (selection: PickerSelection) => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const children = useQuery({
    queryKey: [
      "googleAdsManagerChildren",
      projectId,
      grantAccountId,
      customer.customerId,
    ],
    queryFn: () =>
      listGoogleAdsManagerChildren({
        data: {
          projectId,
          grantAccountId,
          managerId: customer.customerId,
        },
      }),
    enabled: expanded,
  });
  return (
    <div className="rounded-lg border border-base-300 bg-base-100">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-sm"
        onClick={() => setExpanded((open) => !open)}
        aria-expanded={expanded}
      >
        <span className="truncate">
          {customer.displayName ?? customer.customerId}{" "}
          <span className="font-mono text-xs text-base-content/60">
            ({customer.formattedId})
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <AccountChips customer={customer} />
          <ChevronDown
            className={`size-4 transition-transform ${
              expanded ? "rotate-180" : ""
            }`}
          />
        </span>
      </button>
      {expanded ? (
        <div className="space-y-2 border-t border-base-300 p-2">
          {children.isPending ? (
            <div className="flex items-center gap-2 px-2 py-1 text-sm text-base-content/50">
              <span className="loading loading-spinner loading-xs" />
              Loading sub-accounts…
            </div>
          ) : children.isError || children.data?.failure ? (
            <div className="flex items-center gap-2 px-2 py-1 text-xs text-warning">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span>
                Sub-accounts could not be loaded
                {children.data?.failure
                  ? `: ${children.data.failure.errorClass}`
                  : ""}
                {children.data?.partial ? " (list truncated)" : ""}.
              </span>
              <button
                className="btn btn-ghost btn-xs"
                type="button"
                onClick={() => void children.refetch()}
              >
                Retry
              </button>
            </div>
          ) : (children.data?.children.length ?? 0) === 0 ? (
            <p className="px-2 py-1 text-xs text-base-content/60">
              No sub-accounts under this manager.
            </p>
          ) : (
            children.data?.children.map((child) => (
              <CustomerRow
                key={child.customerId}
                projectId={projectId}
                grantAccountId={grantAccountId}
                customer={child}
                selecting={selecting}
                onSelect={onSelectWithLogin(customer.customerId, onSelect)}
              />
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

function onSelectWithLogin(
  managerId: string,
  onSelect: (selection: PickerSelection) => void,
) {
  return (selection: PickerSelection) =>
    onSelect({ ...selection, loginCustomerId: managerId });
}
