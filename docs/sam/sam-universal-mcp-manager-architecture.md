# OpenSEO Universal MCP Manager — Architecture (Phase 3.1-B)

**Branch:** `feat/sam-mcp-phase-3.1`
**Worktree:** `/home/hatem/projects/SEO-Dashboard-phase3.1-worktree`
**Companion Plugin:** `openseo-wordpress-companion` `1.1.1` (contract `1.1.0`, SHA-256 `ac8018079cb85359a96a2741e2e99fd44a471558007903830f6a43a4f797c3d2`)
**Database migrations added:** **Zero** (all existing `ON DELETE CASCADE` / `ON DELETE SET NULL` FKs on `sam_mcp_connections` are reused directly).

---

## 1. Design Principle: Single Subsystem, Zero Duplication

The Universal MCP Management Center consolidates Phase 1/1.1 connection management, Phase 2 WordPress read capabilities, and Phase 3 approval-controlled draft writes into a dedicated SAM surface — **without** duplicating any repository, execution gateway, credential store, or approval engine.

### Reused Core Infrastructure

- `SamExternalMcpRepository` (`src/server/features/sam/mcp/SamExternalMcpRepository.ts`)
- `SamExternalMcpApprovalRepository` (`src/server/features/sam/mcp/SamExternalMcpApprovalRepository.ts`)
- `SamExternalMcpService` (`src/server/features/sam/mcp/SamExternalMcpService.ts`)
- `SamExternalMcpExecutionService` & `samExternalMcpWriteExecution.ts`
- `SamWordPressAdapterService` & `SamWordPressMutationService`
- Existing UI drawers/review components: `SamWordPressEndpointFields`, `SamWordPressDetailsDrawer`, `SamWordPressApprovalQueue`, `SamWordPressApprovalDiff`, `SamWordPressProposalForm`, `SamExternalMcpCredentialFields`, `SamExternalMcpConnectionPanels`, `SamExternalMcpLegacySection`

### Minimal Additive Extensions

1. **Shared pure helpers (`src/shared/samExternalMcpImportExport.ts`):**
   - `MCP_SERVER_TEMPLATES`: `wordpress_read`, `wordpress_write`, `generic_streamable_http`, `generic_sse`.
   - `UNSUPPORTED_MCP_TRANSPORTS`: explicit runtime rejection descriptors for `stdio`, `local_command` (`npx`/`uvx`/`docker exec`), and `websocket`.
   - `parseStandardMcpJsonConfig()` / `exportRedactedMcpJsonConfig()` / `redactSensitiveText()`.
   - `deriveExternalMcpHealthState()` producing truthful states: `configured | disabled | connected | degraded | unauthorized | unreachable | disconnected`.
2. **Repository & Service Lifecycle Extensions (SQLite/D1 + Postgres parity):**
   - `deleteConnection()`: rejects deletion if any approval has `executionState IN ('dispatching', 'reconciling')`; deletes child rows in explicit dependency order inside `runBatch` (safe regardless of SQLite `PRAGMA foreign_keys`, identical on Postgres) and requires exact typed-name confirmation.
   - `reconnectConnection()`: transitions `disconnected → disabled` with `healthStatus: "unknown"`, increments `configVersion`, and logs a `"reconnected"` event.
   - Scope-wide read queries: `listRecentActivityForScope()`, `listApprovalsForScope()`, `listApprovalEventsForScope()`, `listProposalsForScope()`.
3. **Server Functions (`src/serverFunctions/samCapabilities.ts`, all behind `requireAuthenticatedContext` + strict Zod validation):**
   - `reconnectExternalMcpConnectionFn`
   - `deleteExternalMcpConnectionFn`
   - `importExternalMcpJsonFn`
   - `listScopeExternalMcpToolsFn` (includes `inputSchemaJson`, `lastSeenAt`, `riskClass`, grants)
   - `listScopeExternalMcpActivityFn` (merges operation + approval events with redaction, category, server, and search filters)
   - `listScopeWordPressProposalsFn`

## 2. Routing & Navigation Topology

- **Standalone SAM:** `/sam/mcp` (`src/routes/_app/sam_.mcp.tsx`) — supports `?section=...&scope=standalone|project&projectId=...&connectionId=...`.
- **Project-scoped SAM:** `/p/$projectId/sam/mcp` (`src/routes/_project/p/$projectId/sam_.mcp.tsx`) — supports `?section=...&connectionId=...`.
- **First-class navigation entries:**
  - App Sidebar `Connect` group (`src/client/navigation/items.ts`) → `MCP Manager` (`/sam/mcp`) alongside `AI & MCP` (`/ai`).
  - Standalone `/sam` header bar → `MCP Manager` alongside `Chat` and `Skills`.
  - Project `/p/$projectId/sam` tab bar → `MCP Manager` alongside `Chat`, `Action Plans`, `Autopilot`, and `Skills`.
  - `SamSidebarPanel.tsx` → `MCP Manager` link alongside `New chat`.
  - `Sidebar.tsx` → `onSamRoute` updated to match exact `/sam` / `/sam/` paths so navigating to `/sam/mcp` preserves Browse sidebar navigation cleanly.
- **Deduplicated legacy panels (deep links preserved):**
  - `ProjectSettings.tsx` (`#external-mcp`) replaces `SamExternalMcpPanel` with `<SamExternalMcpSummaryCard />` linking directly to `/p/$projectId/sam/mcp`.
  - `SamSkillsTab.tsx` replaces `SamExternalMcpPanel` with `<SamExternalMcpSummaryCard />` linking directly to the active scope's MCP Manager.

## 3. Component Decomposition (`src/client/features/sam/mcp-manager/`)

| File                            | Responsibility                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `SamMcpManagerPage.tsx`         | Shell, Scope Switcher, EN/AR + RTL `dir`, truthful egress banner, keyboard-accessible 8-section nav                 |
| `McpOverviewSection.tsx`        | KPI cards, pending approvals alert, quick actions, connected/staged server table                                    |
| `McpServersSection.tsx`         | Template gallery, unsupported transport disclosures, server list                                                    |
| `ServerEditorForm.tsx`          | Create/edit connection form (WordPress endpoint builder + generic HTTPS + credential fields)                        |
| `ManagedServerCard.tsx`         | Server actions (Edit, Test, Refresh, Enable/Disable, Reconnect/Disconnect, Rotate, Delete w/ confirmation, drawers) |
| `McpToolsSection.tsx`           | Scope-wide tool inventory, search/filters, expandable JSON schema viewer, untrusted annotations banner, grants      |
| `McpPermissionsSection.tsx`     | Global runtime policy, scope isolation summary, per-server policy selector (Autonomous locked)                      |
| `McpApprovalsSection.tsx`       | Scope-wide approval summary + filter chips reusing `SamWordPressApprovalQueue` & `SamWordPressApprovalDiff`         |
| `McpActivitySection.tsx`        | Searchable, filterable, redacted operation + approval audit stream                                                  |
| `McpSecuritySection.tsx`        | Live security posture matrix, blocked transports, legacy quarantine section (admin/owner only)                      |
| `McpSettingsSection.tsx`        | Standard MCP JSON import (dry-run preview + secret stripping + `stdio` rejection) and redacted JSON export          |
| `SamExternalMcpSummaryCard.tsx` | Contextual summary card embedded in Project Settings and Skills tab                                                 |

## 4. SAM Dynamic Tool Exposure & Compatibility

- SAM chat (`prepareSam3TurnBootstrap` → `buildAuthorizedExternalMcpToolset`) dynamically loads only tools that are connected, enabled, authorized for the active scope, compatible with execution policy, and backed by a schema-matched grant.
- Skills (including `wordpress-draft-workflow` and `human-first-seo-writer`) can only intersect/narrow tool access and cannot grant permissions or bypass human approvals.
- Free-first and cache-first SEO research remains completely unchanged.
