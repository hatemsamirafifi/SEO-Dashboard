import { ShieldCheck, ShieldOff } from "lucide-react";
import { useState } from "react";
import type { ExternalMcpScopeInput } from "@/shared/samExternalMcp";
import { UNSUPPORTED_MCP_TRANSPORTS } from "@/shared/samExternalMcpImportExport";
import { SamExternalMcpLegacySection } from "../skills/SamExternalMcpLegacySection";

export function McpSecuritySection({
  scope,
  egressEnabled,
  egressMode,
  canManageQuarantine,
}: {
  scope: ExternalMcpScopeInput;
  egressEnabled: boolean;
  egressMode: string;
  canManageQuarantine: boolean;
}) {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const checks = [
    {
      label: "Production external MCP default",
      value: egressEnabled
        ? `Active (${egressMode})`
        : "Disabled (safe default)",
      ok: !egressEnabled || egressMode === "pinned_gateway",
    },
    {
      label: "Outbound SSRF & HTTPS enforcement",
      value: "HTTPS only · pinned egress gateway · zero direct fallback",
      ok: true,
    },
    {
      label: "Local command / stdio execution",
      value: "Blocked (no subprocesses or package installation)",
      ok: true,
    },
    {
      label: "Credential storage & redaction",
      value: "Encrypted at rest · never returned to browser DOM or logs",
      ok: true,
    },
    {
      label: "Unknown tool default policy",
      value: "Default-deny · untrusted remote annotations · no write grants",
      ok: true,
    },
    {
      label: "WordPress Phase 3.1-A mutation guards",
      value:
        "Draft-only · InnoDB FOR UPDATE · _edit_lock · Elementor guard · 7-field SEO allowlist · autonomous locked",
      ok: true,
    },
  ];

  return (
    <div className="space-y-4 text-xs">
      <section className="rounded-lg border border-base-300 bg-base-100">
        <div className="border-b border-base-300 px-3 py-2 text-sm font-semibold">
          Security Posture &amp; Enforcement Checks
        </div>
        <div className="divide-y divide-base-300">
          {checks.map((item) => (
            <div
              key={item.label}
              className="flex flex-wrap items-center justify-between gap-2 p-3"
            >
              <div className="font-medium">{item.label}</div>
              <div className="flex items-center gap-1.5 text-base-content/75">
                {item.ok ? (
                  <ShieldCheck className="size-3.5 text-success" />
                ) : (
                  <ShieldOff className="size-3.5 text-warning" />
                )}
                <span>{item.value}</span>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-2 rounded-lg border border-base-300 bg-base-100 p-4">
        <h3 className="text-sm font-semibold">Blocked Transports</h3>
        <div className="grid gap-2 md:grid-cols-3">
          {UNSUPPORTED_MCP_TRANSPORTS.map((t) => (
            <div
              key={t.id}
              className="rounded border border-base-300 bg-base-200/40 p-2.5"
            >
              <div className="font-medium text-warning">{t.label}</div>
              <p className="mt-1 text-[11px] text-base-content/70">
                {t.reason}
              </p>
            </div>
          ))}
        </div>
      </section>

      {statusMessage ? (
        <div role="status" className="alert alert-info py-2 text-xs">
          <span>{statusMessage}</span>
        </div>
      ) : null}

      {canManageQuarantine ? (
        <SamExternalMcpLegacySection
          scope={scope}
          egressEnabled={egressEnabled}
          onStatusMessage={setStatusMessage}
        />
      ) : null}
    </div>
  );
}
