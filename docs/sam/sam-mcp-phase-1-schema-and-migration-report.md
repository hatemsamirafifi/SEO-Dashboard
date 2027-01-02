# SAM External MCP & WordPress Integration — Phase 1 Schema & Migration Report

**Date:** 2027-01-01  
**Migrations:** `drizzle/0085_sam_external_mcp.sql` (SQLite/D1) and `drizzle-pg/0062_sam_external_mcp.sql` (PostgreSQL)  
**Production Migrations Executed:** **None** (disposable in-memory libSQL test DBs only)

---

## 1. Normalized Tables (SQLite/D1 & PostgreSQL Parity)

All seven tables are paired in `src/db/sam.schema.ts` and `src/db/pg/sam.schema.ts`, share enum definitions in `src/db/samMcpColumnEnums.ts`, and are exported from `src/db/schema.ts`:

| Table                       | Purpose                                                         | Key Constraints & Indexes                                                                                                                                                                                                                                                                                                               |
| --------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sam_mcp_connections`       | Active/disabled/disconnected scoped MCP server definitions      | `CHECK sam_mcp_connections_scope_check`: `((project_id IS NOT NULL AND owner_user_id IS NULL) OR (project_id IS NULL AND owner_user_id IS NOT NULL))`; `UNIQUE (organization_id, id)`; indexes on `(organization_id, project_id, status)` and `(organization_id, owner_user_id, status)`; `execution_mode` locked to `'analysis_only'`. |
| `sam_mcp_legacy_quarantine` | Staging table for legacy org-scoped KV connections              | `UNIQUE (organization_id, legacy_server_id)`; `import_status IN ('quarantined','promoted','discarded')`; preserves `credential_ciphertext` verbatim; structurally isolated from active connection queries.                                                                                                                              |
| `sam_mcp_credentials`       | Versioned encrypted credentials per connection                  | PK `(organization_id, connection_id, version)`; FK → `sam_mcp_connections (organization_id, id)` `ON DELETE CASCADE`; partial unique index `sam_mcp_credentials_active_idx` where `revoked_at IS NULL`.                                                                                                                                 |
| `sam_mcp_tools`             | Versioned discovered tool catalog per connection                | PK `(organization_id, connection_id, id)`; unique `model_alias` per connection/org (`sam_mcp_tools_alias_unique`); tracks `remote_name`, `identity_discriminator`, `ability_slug`, `schema_fingerprint`, `catalog_version`, `side_effect_hint`, `retired_at`.                                                                           |
| `sam_mcp_tool_grants`       | Explicit default-deny tool grants bound to `schema_fingerprint` | FK → `sam_mcp_tools`; partial unique active grant index where `revoked_at IS NULL`; revoking or changing schema invalidates prior grant.                                                                                                                                                                                                |
| `sam_mcp_operations`        | Pre-dispatch & finalized execution receipts                     | Records `operation_kind` (`read` / `write_blocked`), `status` (`executing` / `ok` / `error` / `blocked`), SHA-256 `argument_hash` (zero raw arguments), `catalog_version`, `credential_version`, `duration_ms`, `error_code`.                                                                                                           |
| `sam_mcp_operation_events`  | Metadata-only audit event stream                                | Zero credentials, zero raw request/response bodies; records `event_type`, `status_code`, `error_code`, `duration_ms`, `actor_user_id`, `created_at`.                                                                                                                                                                                    |

---

## 2. Atomic Operations (`runBatch`)

`src/db/runBatch.ts` was extended minimally with lazy dialect imports and an optional injected `sqliteDb` parameter for libSQL parity tests — **zero direct `.batch(` calls exist outside `src/db/runBatch.ts`**.

Atomic batches guard all authorization-relevant mutations:

- **Credential rotation:** revokes prior active credential version and inserts `version + 1` in one batch.
- **Catalog upsert:** retires vanished tools, updates/inserts discovered tools, invalidates grants on changed `schemaFingerprint`, and bumps `catalog_version` with optimistic `expectedConfigVersion` / `expectedCatalogVersion` checks.
- **Tool grant update:** verifies active non-retired tool matching exact `schemaFingerprint` and `catalog_version`, revokes old grant, inserts new grant atomically.
- **Pre-dispatch `recordOperation` (`dispatchGuard`):** atomically verifies `connections.status = 'active'`, `configVersion`, `catalogVersion`, `tools.retiredAt IS NULL`, `tools.schemaFingerprint`, `grants.effect = 'allow_read'`, and `grants.revokedAt IS NULL` inside the `INSERT ... SELECT ... WHERE EXISTS(...)`.
- **Operation finalization (`finishOperation`):** atomically transitions `executing -> ok|error|blocked` and inserts the metadata-only `execution_finished` event (`ON CONFLICT DO NOTHING`).
- **Legacy quarantine promotion:** atomically inserts `sam_mcp_connections` + re-encrypted `sam_mcp_credentials` and flips `sam_mcp_legacy_quarantine.import_status` to `'promoted'`.

---

## 3. Legacy KV Migration & Quarantine (`P1-T05`)

Resolves the conflict between the XOR scope invariant and legacy org-wide KV entries (`sam3:external_mcp:<organizationId>`):

1. **Idempotent import:** `importLegacyKvConnectionsToQuarantine` generates deterministic IDs `mcpq_<sha256(orgId, legacyServerId)>` and inserts with `ON CONFLICT DO NOTHING`. Duplicate runs never duplicate or overwrite promoted/discarded entries.
2. **Disabled & unassigned by default:** No automatic project or owner assignment; invisible to `listActiveConnectionsForScope()`, tool discovery, chat, skills, workflows, and invocation.
3. **Credential handling:** Calls `inspectLegacyKvCredential` without returning plaintext, recording `credential_status` (`none` / `present` / `unreadable`) and `credential_key_id`. Unreadable credentials cannot be promoted without explicit new credential entry.
4. **Authorized rebinding:** Requires org `owner` or `admin` (`assertCanManageQuarantine`) AND scope authorization (`assertAuthorizedScope`), explicit HTTPS URL validation, optional/default protocol probe (`requireValidation !== false`), and re-encryption into the dedicated `:sam-mcp-credentials-v1` domain.
5. **Rollback & source retention:** Legacy KV keys are **never deleted automatically**. Rolling back a promotion disables/disconnects the promoted connection while keeping the quarantine record and legacy KV source intact.

---

## 4. Schema Parity & Migration Verification

- **`src/db/schema-parity.test.ts`:** Asserts full SQLite/D1 ↔ PostgreSQL column/type/enum/constraint/index parity across all 7 tables (passed inside targeted run).
- **`src/server/features/sam/mcp/samExternalMcpMigration.test.ts`:** Verifies fresh-install and upgrade migration behavior, `CHECK` scope invariant enforcement (rejects both-null and both-set scopes), partial unique indexes, and FK cascades in disposable libSQL DBs.
- **`src/server/features/sam/mcp/samExternalMcpLegacyMigration.test.ts`:** Verifies duplicate imports, interrupted runs, unreadable credentials, unauthorized non-admin rebinding denial, cross-tenant denial, and rollback retention.
