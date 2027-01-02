import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { listScopeExternalMcpActivityFn } from "@/serverFunctions/samCapabilities";
import {
  externalMcpScopeQueryKey,
  type ExternalMcpPublicConnection,
  type ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";

const CATEGORIES = [
  "all",
  "connection",
  "discovery",
  "execution",
  "approval",
  "security",
  "failure",
] as const;

export function McpActivitySection({
  scope,
  connections,
}: {
  scope: ExternalMcpScopeInput;
  connections: readonly ExternalMcpPublicConnection[];
}) {
  const scopeKey = externalMcpScopeQueryKey(scope);
  const [connectionId, setConnectionId] = useState("all");
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>("all");
  const [search, setSearch] = useState("");

  const activityQuery = useQuery({
    queryKey: [...scopeKey, "scope-activity", connectionId, category, search],
    queryFn: () =>
      listScopeExternalMcpActivityFn({
        data: {
          scope,
          ...(connectionId !== "all" ? { connectionId } : {}),
          category,
          search: search.trim() || undefined,
          limit: 100,
        },
      }),
  });

  const items = activityQuery.data?.ok ? activityQuery.data.activity : [];

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Search activity logs"
          className="input input-xs input-bordered min-w-44 flex-1"
          placeholder="Search events, error codes, servers, or approvals…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Filter activity by server"
          className="select select-xs select-bordered"
          value={connectionId}
          onChange={(e) => setConnectionId(e.target.value)}
        >
          <option value="all">All servers</option>
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter activity by category"
          className="select select-xs select-bordered"
          value={category}
          onChange={(e) => {
            const found = CATEGORIES.find((c) => c === e.target.value);
            if (found) setCategory(found);
          }}
        >
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c === "all" ? "All categories" : c}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-ghost btn-xs gap-1"
          onClick={() => void activityQuery.refetch()}
        >
          <RefreshCw className="size-3" />
          Refresh
        </button>
      </div>

      <p className="text-[11px] text-base-content/60">
        All credentials and sensitive payload fields are redacted before display
        or logging.
      </p>

      <div className="rounded-lg border border-base-300 bg-base-100">
        {activityQuery.isLoading ? (
          <p className="p-4 text-base-content/60">Loading activity…</p>
        ) : activityQuery.data?.ok === false ? (
          <p role="alert" className="p-4 text-error">
            {activityQuery.data.error}
          </p>
        ) : items.length === 0 ? (
          <p className="p-6 text-center text-base-content/60">
            No activity records match your filters.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="table table-xs">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Source</th>
                  <th>Server</th>
                  <th>Event</th>
                  <th>Status / Error</th>
                  <th>Duration</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td
                      dir="ltr"
                      className="whitespace-nowrap text-base-content/60"
                    >
                      {item.createdAt.slice(0, 19).replace("T", " ")}
                    </td>
                    <td>
                      <span className="badge badge-xs badge-ghost">
                        {item.source}
                      </span>
                    </td>
                    <td>{item.connectionName}</td>
                    <td dir="ltr" className="font-mono text-[11px]">
                      {item.eventType}
                    </td>
                    <td dir="ltr" className="font-mono text-[11px]">
                      {item.errorCode ? (
                        <span className="text-error">{item.errorCode}</span>
                      ) : (
                        (item.statusCode ?? "—")
                      )}
                    </td>
                    <td dir="ltr" className="text-base-content/60">
                      {item.durationMs !== null ? `${item.durationMs}ms` : "—"}
                    </td>
                    <td className="max-w-xs truncate" dir="auto">
                      {item.note ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
