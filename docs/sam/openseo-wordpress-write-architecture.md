# OpenSEO WordPress Write Architecture (Phase 3)

**Branch:** `feat/sam-mcp-phase-3` (base: Phase 2 checkpoint `77a04f9c`)
**Companion Plugin:** `openseo-wordpress-companion` `1.1.0` (`GPL-2.0-or-later`)
**Default production posture:** **Disabled** (`SAM_EXTERNAL_MCP_ENABLED=false`, egress mode `"disabled"`, connection `execution_mode="analysis_only"`).

## 1. End-to-End Architecture

Phase 3 extends the Phase 1/1.1 Universal External MCP foundation and Phase 2 WordPress Companion Plugin without modifying SAM's core agent loop, without forking `mcp-adapter 0.7.4`, and without creating a duplicate dashboard or parallel workflow engine.

```text
User / SAM Chat (wp_propose_* tools only)
        │
        ▼
SamWordPressMutationService (builds diff, sequential WP reads, published -> proposal_only)
        │
        ▼
SamExternalMcpApprovalRepository (D1/SQLite + PG parity: sam_mcp_approvals, sam_mcp_approval_events)
        │  [Human clicks Approve in SamWordPressApprovalQueue — LLM can NEVER approve]
        ▼
SamExternalMcpExecutionService.invokeApprovedWrite (14-step unified gateway)
  1. Org + project/standalone owner authorization
  2. Connection ownership & enabled status
  3. Credential resolution (versioned encryption, zero plaintext/fallback)
  4. Tool grant (`allow_write_with_approval`) & schema fingerprint match
  5. Dynamic JSON Schema + Zod validation (no generic wrappers)
  6. Local policy (`execution_mode === "approval_required"`, never `"autonomous"`)
  7. Atomic single-claim approval verification (zero DB tx held across network I/O)
  8. Revision/concurrency token + idempotency key binding
  9. Pinned egress gateway (`docker/sam-mcp-gateway`, zero direct fallback)
 10. WordPress transport gate (`openseo_draft_writer` on `/openseo-mcp/v1/write`)
 11. WordPress ability-level guards (draft-only, post/page, author, Elementor, MySQL GET_LOCK)
 12. Readback verification + durable receipt persistence (`{$wpdb->prefix}openseo_mcp_receipts`)
 13. Audit event recording (`sam_mcp_approval_events`, `sam_mcp_operations`)
 14. SAM trace bus lifecycle telemetry
```

## 2. Key Component Map

### WordPress Companion Plugin (`wordpress/openseo-wordpress-companion/`)

- `includes/class-mcp-server.php`: Keeps `openseo-read-v1` (`/openseo-mcp/v1/mcp`, 9 tools) isolated from `openseo-write-v1` (`/openseo-mcp/v1/write`, 17 tools).
- `includes/class-permissions.php`: Defines `openseo_seo_reader` (unchanged read-only) and `openseo_draft_writer` (draft-scoped OpenSEO caps only; native REST writes remain `403`).
- `includes/class-receipt-store.php`: Durable `{$wpdb->prefix}openseo_mcp_receipts` table with unique `(blog_id, idempotency_key)` constraint + in-memory fallback for PHP unit tests.
- `includes/class-concurrency.php`: Deterministic SHA-256 token covering content, status, author, taxonomies, featured media, SEO overrides, and builder ownership + per-post MySQL `GET_LOCK`/`RELEASE_LOCK`.
- `includes/class-builder-inspector.php`: `assert_safe_for_draft_mutation()` blocks Elementor-managed objects (`openseo_elementor_protected`) and unsupported/unknown block structures.
- `includes/seo/class-{yoast,rankmath,seo-adapter-manager}-adapter.php`: Allowlisted draft-only SEO patching with `clean_post_cache`, `save_post`, readback verification, and `high_impact_changes`.
- `includes/class-write-abilities.php`: Registers the 8 Phase 3 abilities.

### OpenSEO Application (`src/`)

- **Schema & Migrations (SQLite/D1 + PG parity):**
  - `src/db/sam-mcp.schema.ts`, `src/db/sam-wordpress.schema.ts`, `src/db/schema.ts`
  - `src/db/pg/sam-mcp.schema.ts`, `src/db/pg/sam-wordpress.schema.ts`
  - `drizzle/0087_sam_wordpress_write_approvals.sql` & `drizzle-pg/0064_sam_wordpress_write_approvals.sql`
- **Repositories & Execution Gateway:**
  - `src/server/features/sam/mcp/SamExternalMcpApprovalRepository.ts`
  - `src/server/features/sam/mcp/SamExternalMcpRepository.ts` (`setExecutionMode` rejects `autonomous`; automatic staleness on credential/catalog/grant/connection changes)
  - `src/server/features/sam/mcp/samExternalMcpWriteExecution.ts` & `SamExternalMcpExecutionService.ts`
  - `src/server/features/sam/wordpress/SamWordPressMutationService.ts`
  - `src/server/features/sam/wordpress/samWordPressWriteContracts.ts`
- **UI, Server Functions, Tools & Skills:**
  - `src/serverFunctions/samCapabilities.ts`, `samExternalMcpCapabilitiesHandler.ts`, `samWordPressCapabilitiesHandler.ts`
  - `src/client/features/sam/skills/{SamWordPressEndpointFields,SamWordPressDetailsDrawer,SamWordPressApprovalQueue,SamWordPressApprovalDiff,SamWordPressProposalForm,SamExternalMcpConnectionPanels}.tsx`
  - `src/server/features/sam/wordpress/samWordPressProposalTools.ts` (`wp_propose_*`)
  - `src/server/features/sam/skills/builtin/wordpress-draft-workflow/SKILL.md` + updated `human-first-seo-writer/SKILL.md`

## 3. Hard Non-Goals Preserved in Phase 3

- Publishing or scheduling posts/pages (`publish`, `future`).
- Direct mutation of published, private, or scheduled objects (stored strictly as `proposal_only`).
- Deleting or trashing posts, pages, media, or terms.
- Editing Elementor JSON, builder layouts, or raw WordPress metadata.
- Autonomous write execution (`autonomous` hard-rejected).
- Installing or enabling external MCP in production.
