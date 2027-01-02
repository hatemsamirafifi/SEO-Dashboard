# SAM External MCP & WordPress Integration — Revised Phase 1 Implementation Plan

**Status:** Design Specification Only — **NOT APPROVED FOR IMPLEMENTATION**  
**Prerequisite:** Formal review and approval of the Phase 0 Acceptance Report.

This document revises the Phase 1 design from `sam-external-mcp-wordpress-plan.md` to explicitly resolve the three architectural issues required by the Phase 0 mandate:

1. Legacy organization-scoped KV migration without breaking the DB scope invariant.
2. Unified non-bypassable authorization and pre-wrap lifecycle instrumentation.
3. Execution modes (`Analysis Only`, `Approval Mode`, `Autonomous Mode`), action-bound approvals, and optional future two-person publishing policy.

---

## 1. Resolution 1 — Legacy KV Quarantine / Staging Migration

### The Conflict in the Original Plan

The original Phase 1 schema required every row in `sam_mcp_connections` to satisfy:

```sql
CHECK (
  (project_id IS NOT NULL AND owner_user_id IS NULL)
  OR (project_id IS NULL AND owner_user_id IS NOT NULL)
)
```

At the same time, it proposed importing legacy organization-scoped KV records (`sam3:external_mcp:<organizationId>`) as "disabled and unassigned" — which violates the `CHECK` constraint.

### Approved Resolution: Separate Quarantine Table

**Do NOT weaken the `CHECK` constraint on `sam_mcp_connections`.** Instead, introduce a dedicated staging/quarantine table:

- **`sam_mcp_legacy_quarantine`** (paired in `src/db/sam.schema.ts` and `src/db/pg/sam.schema.ts`):
  - `id` (text PK, deterministic from `orgId + legacyServerId` for idempotency)
  - `organization_id` (text NOT NULL FK → `organization.id` ON DELETE CASCADE)
  - `legacy_server_id` (text NOT NULL)
  - `name`, `endpoint_url`, `transport`, `auth_kind`, `header_name`, `cost_class`, `allowed_tools_json`, `blocked_tools_json`, `read_only_tools_json`, `max_timeout_ms`
  - `credential_ciphertext` (text NULL — **preserved encrypted verbatim; never decrypted into plaintext logs or responses**)
  - `credential_key_id` (text NULL)
  - `legacy_updated_at` (text NULL)
  - `import_status` (`'quarantined' | 'promoted' | 'discarded'`, NOT NULL DEFAULT `'quarantined'`)
  - `promoted_connection_id` (text NULL FK → `sam_mcp_connections.id` ON DELETE SET NULL)
  - `promoted_by_user_id` (text NULL FK → `user.id` ON DELETE SET NULL)
  - `promoted_at` (text NULL)
  - `imported_at` (text NOT NULL)
  - UNIQUE `(organization_id, legacy_server_id)`

### Migration & Safety Rules

1. **Never auto-assign:** Legacy org-wide connections are NEVER automatically granted to any project or user.
2. **Hard runtime isolation:** `SamExternalMcpRepository.listActiveConnectionsForScope()` queries `sam_mcp_connections` ONLY. Rows in `sam_mcp_legacy_quarantine` are structurally invisible to tool discovery, `prepareSam3TurnBootstrap`, chat, skills, workflows, and invocation endpoints.
3. **Idempotent import:** Upsert on `(organization_id, legacy_server_id)` with `ON CONFLICT DO NOTHING` — re-running the importer never duplicates or overwrites a promoted/discarded entry.
4. **Authorized promotion flow:**
   - Only an org admin or authorized project manager can inspect quarantined metadata (no secrets returned).
   - To promote, the user explicitly chooses: (a) target `project_id` OR standalone `owner_user_id`, (b) verifies/re-enters credentials or explicitly re-encrypts the existing ciphertext under the current versioned key, (c) runs a real connection test + protocol negotiation + tool discovery, and (d) sets `execution_mode` (forced to `'analysis_only'` initially).
   - Promotion executes atomically via `runBatch` (D1) / transaction (Postgres): inserts into `sam_mcp_connections` + `sam_mcp_credentials`, marks quarantine row `import_status = 'promoted'`, and records an audit event.
5. **Rollback & recovery:**
   - Keep legacy KV reads behind a read-only migration flag until all orgs are verified; never delete the KV keys automatically during Phase 1.
   - To roll back promotion, disable/soft-delete the promoted `sam_mcp_connections` row and retain the quarantine row with encrypted ciphertext intact for re-promotion or discard.

---

## 2. Resolution 2 — Unified Non-Bypassable Authorization & Lifecycle Instrumentation

### Current Gap

In `src/server/features/sam/SamChatAgent.ts`:

- Line 729 calls `this.wrapSamToolsWithLifecycle(tools, lifecycle)` on native tools.
- Line 756 executes `Object.assign(tools, boot.externalTools)` **after** lifecycle wrapping and MCP provenance counting.
- Direct server-function calls, skills, workflows, and resumed sessions do not share a single authorization gate.
- `approvedToolNames` on `discoverAndAdaptExternalMcpTools` has no production caller.

### Revised Single Execution Seam

All entry points — **Chat, Skills, Workflows, Direct API calls, and Resumed Sessions** — MUST route external tool calls through one server-side service:

`SamExternalMcpExecutionService.invoke(intent)`

```text
Entrypoints:
  - SamChatAgent (chat turn, merged BEFORE wrapSamToolsWithLifecycle)
  - Custom Skills (samSkillOrchestrator — can narrow allowlist only)
  - Autopilot Workflows (stepExecutor)
  - Direct TanStack server functions (samExternalMcpOperations.ts)
  - Resumed tasks (samTaskLifecycle / samAutoContinuation)
          │
          ▼
SamExternalMcpExecutionService.invoke(intent)
  1. Resolve server-side actor, organizationId, scope (projectId | ownerUserId)
  2. Reject quarantined / disabled / revoked / expired connections
  3. Enforce Execution Mode (analysis_only | approval_mode | autonomous_mode)
  4. Resolve canonical operation & exact WordPress ability_slug (reject opaque wrappers!)
  5. Validate arguments independently with strict JSON Schema validator
  6. Compute server-side risk class (NEVER trust remote annotations or LLM claims)
  7. Check standing read grant OR atomically claim single-use action-bound approval
  8. Re-check target revision & catalog_version / credential_version freshness
  9. Persist pre-dispatch operation row (status = 'executing', idempotency_key)
 10. Invoke MCP SDK client through approved outbound egress boundary
 11. Handle isError, timeouts (→ outcome_unknown), size caps, untrusted framing
 12. Record metadata-only audit event (zero credentials/raw bodies/PII)
 13. Persist receipt & link to SAM task checkpoint / lifecycle telemetry
```

### Lifecycle & Fallback Fixes

1. **Merge BEFORE wrap:** In `SamChatAgent.beforeTurn`, resolve authorized external tool adapters (using real `SamCapabilityDescriptor` records with `source: "external_mcp"`, `evidenceProvenance: "external_untrusted"`) and merge them into `tools` **before** `wrapSamToolsWithLifecycle(tools, lifecycle)` and before `turnMcpToolNames` provenance counting (tracking native vs. external counts separately).
2. **Real descriptor propagation:** Pass `SamCapabilityDescriptor[]` into `selectSamActiveTools` so empty skill allowlists (`[]`) mean **zero** external tools (never "all tools").
3. **Graceful degradation:** If an external MCP server is unreachable, quarantined, disabled, or times out during discovery, mark that connection `unavailable` in turn metadata and continue ordinary SAM research (`DataRouter`, `SearXNG`, cached keywords, browser bridge) with zero interruption.

---

## 3. Resolution 3 — Execution Modes & Action-Bound Approvals

Preserves the exact three-mode model from `SAM-Universal-MCP-Platform-Master-Plan.md`:

| Mode                  | Default                                                               | Allowed Operations                                                                                                   |
| --------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **`analysis_only`**   | **Default for every newly connected integration**                     | Read-only allowlisted tools/abilities within standing scoped grant. Zero writes.                                     |
| **`approval_mode`**   | Default write mode once explicitly enabled by authorized admin        | Writes allowed ONLY with a valid, unexpired, single-use, action-bound human approval.                                |
| **`autonomous_mode`** | **DISABLED (gated behind separate future phase & security approval)** | Explicitly allowlisted LOW-risk operations only, bounded by per-run/per-day caps, emergency stop, and anomaly pause. |

### Action-Bound Approval Record (`sam_mcp_approvals` + `sam_mcp_operations`)

Every approval MUST bind all 10 immutable fields server-side:

1. `organization_id` and scope (`project_id` OR `owner_user_id`)
2. `connection_id` and confirmed remote site identity (`site_url`, optional `blog_id`)
3. `exact_ability` (or `remote_tool_name` for non-WP MCP servers — never an outer generic wrapper)
4. `target_object` (content type + remote ID + slug/URL)
5. `payload_digest` (SHA-256 of canonicalized arguments / before-after diff artifact)
6. `base_revision` (remote revision/modified timestamp at proposal time)
7. `credential_version` and `catalog_version`
8. `expires_at` (short TTL; e.g. 24h for drafts/edits, 1h for publish)
9. `idempotency_key` (unique per `org + connection`)
10. `decision_actor_id`, `decision`, `decided_at`, `consumed_at` (atomic single claim)

### Publishing Policy & Future Two-Person Approval

- **Separate explicit approval for publishing:** Draft creation or content updates NEVER authorize publishing or scheduling. Publishing requires its own approval record bound to the exact reviewed revision, site, destination status (`publish` / `future`), and site-timezone + UTC scheduled time.
- **Optional two-person publishing approval (future configurable policy — NOT MVP dependency):**
  - Add nullable column `required_approvals_count` (default `1`) on connection/project execution policy and a child table `sam_mcp_approval_signatures(approval_id, actor_user_id, decision, decided_at)` with `UNIQUE (approval_id, actor_user_id)` and a repository check `decided_by !== requested_by` when `required_approvals_count >= 2`.
  - Ships disabled (`required_approvals_count = 1`) in Phase 1/3 so single-operator teams are unblocked while enterprise/production teams can opt into four-eyes publishing later without schema rework.

---

## 4. Revised Phase 1 Scope & Prerequisites

Before writing any Phase 1 code:

1. User approves Phase 0 Acceptance Report (including the egress/gateway decision from `sam-mcp-phase-0-security-verification.md`).
2. Install a bounded JSON Schema validator (e.g., `ajv` or strict subset validator) with external `$ref` disabled — currently only `zod` is installed.
3. Add paired Drizzle tables in `src/db/sam.schema.ts` and `src/db/pg/sam.schema.ts`: `sam_mcp_connections`, `sam_mcp_legacy_quarantine`, `sam_mcp_credentials`, `sam_mcp_tools`, `sam_mcp_tool_grants`, `sam_mcp_operations`, `sam_mcp_approvals`, `sam_mcp_approval_signatures` (optional future), `sam_mcp_operation_events`, `sam_wordpress_sites`, `sam_wordpress_capabilities`.
4. Implement `SamExternalMcpRepository`, `SamExternalMcpService`, `SamExternalMcpExecutionService`, and upgrade `samExternalMcpClient.ts` to `@modelcontextprotocol/sdk` (`StreamableHTTPClientTransport`) over the approved egress boundary.
5. Keep write/publish feature flags strictly `false` in Phase 1.

_(No Phase 1 code or migrations have been created during Phase 0.)_
