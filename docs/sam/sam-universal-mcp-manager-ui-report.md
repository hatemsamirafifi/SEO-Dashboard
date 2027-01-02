# OpenSEO Universal MCP Manager — UI & UX Report (Phase 3.1-B)

**Branch:** `feat/sam-mcp-phase-3.1`
**Routes:** `/sam/mcp` (Standalone SAM + Scope Switcher) and `/p/$projectId/sam/mcp` (Project-scoped)
**Design system:** OpenSEO Tailwind + DaisyUI (`btn`, `badge`, `alert`, `table`, `input`, `select`, `base-*` surfaces) with `lucide-react` icons.

---

## 1. Eight-Section Navigation

| Section         | Purpose                      | Key Controls                                                                                                                                                                                                                                                            |
| --------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**    | At-a-glance status & KPIs    | Total servers, Connected count, Discovered tools, Pending approvals, quick action buttons, connected/staged server table                                                                                                                                                |
| **Servers**     | Full connection lifecycle    | 4 supported templates (WP Read-only, WP Draft Writes, Generic Streamable HTTP, Generic SSE), collapsed Unsupported Transports disclosure, Add/Edit form, Test, Refresh, Enable/Disable, Reconnect/Disconnect, Rotate, WordPress details, typed-name Delete confirmation |
| **Tools**       | Scope-wide tool inventory    | Search, server & risk filters, expandable Input Schema JSON viewer, schema fingerprint & last discovery timestamp, untrusted annotations banner, `Allow read` / `Allow with approval` / `Revoke`                                                                        |
| **Permissions** | Policy & scope isolation     | Non-overridable global egress banner, `Analysis Only` / `Approval Mode` / locked `Autonomous Mode`, active scope summary, per-server policy selector                                                                                                                    |
| **Approvals**   | Scope-wide Approval Center   | Status filter chips (`All`, `Pending`, `Approved`, `Executed`, `Stale`, `Rejected`, `Expired`, `Proposal only`), summary table, reused `SamWordPressApprovalQueue`, `SamWordPressApprovalDiff`, and `SamWordPressProposalForm`                                          |
| **Activity**    | Audit & observability stream | Search, server filter, category filter (`connection`, `discovery`, `execution`, `approval`, `security`, `failure`), merged operation + approval events with redacted payloads                                                                                           |
| **Security**    | Posture & legacy quarantine  | Live security checks table, blocked transports grid, admin/owner-only `SamExternalMcpLegacySection`                                                                                                                                                                     |
| **Settings**    | Config import / export       | Standard MCP JSON import with live dry-run preview (explicit `UNSUPPORTED_TRANSPORT` rejection & secret stripping), redacted JSON export download                                                                                                                       |

## 2. Deduplication & Preserved Deep Links

- `ProjectSettings.tsx` (`#external-mcp` anchor preserved) now renders `<SamExternalMcpSummaryCard />` linking directly to `/p/$projectId/sam/mcp`.
- `SamSkillsTab.tsx` now renders `<SamExternalMcpSummaryCard />` linking to the active scope's MCP Manager.
- First-class `MCP Manager` links live in:
  - Sidebar `Connect` group (`/sam/mcp`)
  - Standalone `/sam` header bar
  - Project `/p/$projectId/sam` tab bar
  - `SamSidebarPanel.tsx` (`/p/$projectId/sam/mcp`)

## 3. Actual UI Screenshots (`docs/sam/screenshots/phase-3.1/`)

All screenshots were captured directly from real Chrome Playwright E2E runs (`e2e/sam-mcp-manager.spec.ts`, `1 passed`, `19.1s`) against an isolated D1 instance with real backend persistence (zero mock data):

| Screenshot                                                                                 | Viewport / State             | Verified Visually                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------ | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`overview-desktop.png`](./screenshots/phase-3.1/overview-desktop.png)                     | `1440×900` LTR — Overview    | Sidebar `MCP Manager` active highlight, `Gateway disabled` badge, Scope Switcher, truthful disabled banner, 8-section nav, 4 KPI cards                                                       |
| [`servers-desktop.png`](./screenshots/phase-3.1/servers-desktop.png)                       | `1440×900` LTR — Servers     | 4 template cards, collapsed Unsupported Transports disclosure, live saved WordPress + edited Generic MCP cards with truthful `configured` / `analysis_only` badges and zero leaked passwords |
| [`tools-permissions-desktop.png`](./screenshots/phase-3.1/tools-permissions-desktop.png)   | `1440×900` LTR — Permissions | Global Runtime Policy (`Disabled by default`), `Autonomous Mode (Locked)`, Scope Isolation summary, per-server policy selectors                                                              |
| [`approvals-activity-desktop.png`](./screenshots/phase-3.1/approvals-activity-desktop.png) | `1440×900` LTR — Activity    | Search input, server & category filter selects, redaction notice (captured mid-load)                                                                                                         |
| [`security-settings-import.png`](./screenshots/phase-3.1/security-settings-import.png)     | `1440×900` LTR — Settings    | Real import result banner (`Imported 1 server(s) in disabled state (all secrets stripped). Rejected 1 entr(ies).`), redacted export button reflecting all 3 persisted connections            |
| [`arabic-rtl-desktop.png`](./screenshots/phase-3.1/arabic-rtl-desktop.png)                 | `1440×900` RTL — Overview    | Clean right-to-left mirroring across header, scope selector, nav tabs, KPI cards (`3` servers, `1 WordPress · 2 generic`), and table                                                         |
| [`mobile-responsive.png`](./screenshots/phase-3.1/mobile-responsive.png)                   | `390×844` Mobile — Overview  | Clean responsive stacking with wrapping section nav, 2-column KPI grid, and horizontally scrollable table                                                                                    |

## 4. Accessibility & Bilingual Support

- Keyboard-focusable native buttons, links, `<select>`, and `<textarea>` controls with explicit labels and `aria-current="page"` on active section buttons.
- `role="status"` and `role="alert"` on all feedback, warnings, and confirmation banners.
- User-entered names/notes use `dir="auto"`; technical URLs, slugs, timestamps, and JSON payloads use `dir="ltr"`.
- Zero secrets or Application Passwords are ever rendered in the DOM.
