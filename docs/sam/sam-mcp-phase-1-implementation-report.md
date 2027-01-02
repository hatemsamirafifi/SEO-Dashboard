# SAM External MCP & WordPress Integration — Phase 1 Implementation Report

**Date:** 2027-01-01  
**Branch:** `feat/sam-mcp-phase-1` (`95aeb143..06744324`)  
**Total Phase 1 Code Diff:** `57 files changed, 12,211 insertions(+), 646 deletions(-)`

---

## 1. Architecture Summary

Phase 1 extends SAM's existing outbound MCP foundation into a provider-independent, fail-closed, read-only external MCP layer without modifying SAM's core agent loop or inbound OpenSEO MCP server:

```text
Project Settings / Standalone SAM / Project SAM Skills Tab
        │  (src/serverFunctions/samCapabilities.ts — Zod + requireAuthenticatedContext)
        ▼
samExternalMcpCapabilitiesHandler.ts  (+ Support + LegacyHandlers)
        │
        ├── SamExternalMcpService (create/update/test/enable/rotate/revoke/disconnect/quarantine)
        ├── SamExternalMcpDiscoveryService (explicit-only bounded discovery, default-deny)
        └── SamExternalMcpExecutionService (ONE non-bypassable gateway for all 6 entry points)
                │
                ├── samExternalMcpEgress.ts + url-policy.ts (HTTPS-only, fail-closed DNS, no redirects)
                ├── samExternalMcpCrypto.ts (:sam-mcp-credentials-v1, origin-bound Basic/Bearer/API-key)
                ├── samExternalMcpSchemaValidator.ts (CfWorkerJsonSchemaValidator, SHA-256 fingerprint)
                ├── samExternalMcpReadPolicy.ts (wrapper block + strict Phase 1 read-only filter)
                ├── samExternalMcpClient.ts (@modelcontextprotocol/sdk StreamableHTTPClientTransport)
                └── SamExternalMcpRepository.ts (7 Drizzle tables, SQLite/D1 + PG parity, runBatch atomicity)
```

---

## 2. Implementation Inventory by Task (`P1-T01` – `P1-T09`)

### P1-T01 — Outbound Network Security Hardening (`3fccc22e`)

- `src/server/lib/audit/url-policy.ts` (+ `.test.ts`)
- `src/server/features/sam/mcp/samExternalMcpEgress.ts` (+ `.test.ts`)
- `src/server/features/sam/mcp/phase0/samMcpPhase0NetworkSecurity.test.ts` (updated to assert fixed behavior rather than Phase 0 bugs)

### P1-T02 — Standards-Compliant MCP SDK Client (`3fccc22e`, extended `59eb5e95`)

- `src/server/features/sam/mcp/samExternalMcpClient.ts` (+ `.test.ts`)
- `src/shared/samExternalMcp.ts` (added `basic_app_password`, `externalMcpErrorCodeSchema`, M4 scoped DTO schemas)
- Legacy `discoverAndAdaptExternalMcpTools` refuses to expose executable tools outside `NODE_ENV === "test"` with injected transport.

### P1-T03 — Dynamic JSON Schema Validation (`3fccc22e`)

- `src/server/features/sam/mcp/samExternalMcpSchemaValidator.ts` (+ `.test.ts`)
- Uses `@modelcontextprotocol/sdk/validation/cfworker` (`CfWorkerJsonSchemaValidator` via already-installed `@cfworker/json-schema@4.1.1`). Zero new dependencies, zero `eval`/`new Function`, zero `ajv` imports.

### P1-T04 — Scoped MCP Registry & Persistence (`1da5dfba`, extended `59eb5e95`)

- `src/db/sam.schema.ts`, `src/db/pg/sam.schema.ts`, `src/db/samMcpColumnEnums.ts`, `src/db/schema.ts`, `src/db/runBatch.ts`, `src/db/schema-parity.test.ts`
- `drizzle/0085_sam_external_mcp.sql`, `drizzle/meta/_journal.json`
- `drizzle-pg/0062_sam_external_mcp.sql`, `drizzle-pg/meta/_journal.json`
- `src/server/features/sam/mcp/SamExternalMcpRepository.ts` (+ `.test.ts`), `samExternalMcpRepositoryQueries.ts`, `samExternalMcpMigration.test.ts`, `samExternalMcpTestFixtures.ts`

### P1-T05 — Legacy KV Migration & Quarantine (`1da5dfba`)

- `src/server/features/sam/mcp/samExternalMcpLegacyImport.ts`
- `src/server/features/sam/mcp/samExternalMcpLegacyMigration.test.ts`
- `SamExternalMcpService.ts` (`importLegacyKvConnectionsToQuarantine`, `listLegacyQuarantineForOrg`, `promoteLegacyQuarantinedConnection`, `discardLegacyQuarantinedConnection`)

### P1-T06 — Credential & Authentication Security (`1da5dfba`, extended `59eb5e95`)

- `src/server/features/sam/mcp/samExternalMcpCrypto.ts` (+ `.test.ts`)
- Domain-separated encryption key (`:sam-mcp-credentials-v1`), forbidden header allowlist/denylist, strict Zod credential union, origin-bound HTTPS-only header resolution, fail-closed missing-key/revoked/mismatch handling, recursive secret + optional PII redaction.

### P1-T07 — Safe Tool Discovery & Registry (`59eb5e95`)

- `src/server/features/sam/mcp/SamExternalMcpDiscoveryService.ts` (+ `.test.ts`)
- `src/server/features/sam/mcp/samExternalMcpReadPolicy.ts`
- Bounded discovery (`MAX_DISCOVERY_PAGES = 20`, `MAX_DISCOVERED_TOOLS = 250`), collision-resistant `ext_<conn>_<label>_<id>` aliases (`<= 64` chars), sanitized prompt-injection-stripped descriptions, versioned snapshot upsert, automatic grant invalidation on `schemaFingerprint` change, `elementor-enable-elementor-abilities` regression, generic wrapper `execute-ability` block.

### P1-T08 — Unified SAM Execution Gateway & Lifecycle Fix (`59eb5e95`)

- `src/server/features/sam/mcp/SamExternalMcpExecutionService.ts` (+ `.test.ts`)
- `src/server/features/sam/mcp/samExternalMcpConnectionAccess.ts` (cohesive transport, concurrency slot, result framing, retry-auth, and blocked-audit helpers)
- `src/server/features/sam/SamChatAgent.ts` (merges external tools **before** `wrapSamToolsWithLifecycle` via `registerSamTurnTools`; tracks `toolsMcp` and `toolsExternalMcp` separately)
- `src/server/features/sam/samTurnBootstrap.ts` (persisted DB-backed toolset resolution only — no live network discovery inside ordinary research turns; graceful fallback preserving native SEO research)
- `src/server/features/sam/samToolSelection.ts` (+ `.test.ts`), `src/server/features/sam/capabilities/samCapabilityRegistry.ts` (fixes empty allowlist `[]` → `[]` invariant; propagates real `external_mcp` descriptors & `external_untrusted` provenance)
- `src/server/features/sam/samGenerationModel.ts`, `src/server/features/sam/samTurnTelemetry.ts` (`toolsExternalMcp`), `src/shared/samTaskState.ts` (`external_untrusted`)

### P1-T09 — Scoped Connection Management UI & Server Functions (`06744324`)

- `src/serverFunctions/samCapabilities.ts` (14 thin TanStack server functions using `requireAuthenticatedContext` + Zod validation)
- `src/server/features/sam/mcp/samExternalMcpCapabilitiesHandler.ts`, `samExternalMcpCapabilitiesSupport.ts`, `samExternalMcpLegacyHandlers.ts`
- `src/server/features/sam/mcp/samCapabilitiesServerFunctions.test.ts`
- `src/client/features/sam/skills/SamExternalMcpPanel.tsx`, `SamExternalMcpConnectionCard.tsx`, `SamExternalMcpConnectionPanels.tsx`, `SamExternalMcpCredentialFields.tsx`, `SamExternalMcpLegacySection.tsx`
- Mount points: `src/client/features/projects/ProjectSettings.tsx` (`<section id="external-mcp">`), `src/client/features/sam/skills/SamSkillsTab.tsx` (optional `projectId`), `src/client/features/sam/SamChat.tsx` (passes `projectId`).

---

## 3. Code Quality & Modularity Notes

- All 53 Phase 1 `.ts`/`.tsx` files pass `prettier --check` cleanly.
- `pnpm lint` (`oxlint . --type-aware`) reports **0 errors and 167 warnings** across `2,195` files — identical to the pre-existing Phase 0 baseline (`0` new warnings in Phase 1).
- All Phase 1 source files obey `max-lines: 400` and `max-lines-per-function: 320` via cohesive helper modules (`samExternalMcpConnectionAccess.ts`, `samExternalMcpCapabilitiesSupport.ts`, `samExternalMcpLegacyHandlers.ts`, `SamExternalMcpConnectionPanels.tsx`).
- No WordPress-specific code was added to SAM's core agent loop. No Companion Plugin code was implemented.
