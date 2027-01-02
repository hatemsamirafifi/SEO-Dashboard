# SAM WordPress Approval Policy (Phase 3)

**Source of truth:** `src/server/features/sam/mcp/SamExternalMcpApprovalRepository.ts`, `src/server/features/sam/mcp/SamExternalMcpRepository.ts`, `src/server/features/sam/mcp/samExternalMcpWriteExecution.ts`, `src/server/features/sam/wordpress/samWordPressProposalTools.ts`

## 1. Execution Modes

| Mode                | Default | Allowed Operations                                                       | Status in Phase 3             |
| ------------------- | ------- | ------------------------------------------------------------------------ | ----------------------------- |
| `analysis_only`     | **Yes** | Read abilities only; zero mutations                                      | Active default                |
| `approval_required` | No      | Human-approved **draft-only** writes on `/openseo-mcp/v1/write`          | Enabled opt-in (test/staging) |
| `autonomous`        | No      | None — hard-rejected by `SamExternalMcpRepository.setExecutionMode` & UI | **Disabled**                  |

## 2. Action-Bound Approval Record (`sam_mcp_approvals`)

Every approval binds immutably to:

- `organization_id`, scope (`project_id` or `owner_user_id`), `connection_id`
- Confirmed WordPress site identity (`site_url`, `site_name`)
- `requesting_actor_user_id` and `approving_actor_user_id` (populated only by an authenticated human action)
- `target_object_kind` (`draft_post`, `draft_page`, `existing_object`) & `target_object_id`
- Exact `ability_slug` and canonicalized arguments / `payload_hash` (SHA-256)
- `base_concurrency_token` (null for new drafts; 64-hex SHA-256 for existing drafts)
- `credential_version`, `catalog_version`, `schema_fingerprint`
- `idempotency_key` (unique per logical operation)
- `expires_at` and `execution_policy` (`approval_required` or `proposal_only`)

Any change to connection configuration, credential rotation, disable/disconnect, catalog refresh, or tool grant revocation automatically transitions affected pending/approved records to **`stale`**.

## 3. Approval & Execution State Machines

**Approval status:**
`pending` → `approved` → `consumed`
Alternative terminal states: `rejected`, `expired`, `cancelled`, `stale`, `proposal_only` (non-executable review record for published/non-draft objects).

**Execution state:**
`pending_approval` → `approved` → `dispatching` → `succeeded` | `failed` | `outcome_unknown`
Recovery/cancellation: `outcome_unknown` / `dispatching` → `reconciling` → `succeeded` | `failed`; pre-dispatch cancel → `cancelled_before_dispatch`.

## 4. Non-Bypassable Enforcement Guarantees

1. **LLM cannot self-approve:** SAM chat tools (`wp_propose_*`) can only create `pending` or `proposal_only` records. They have no access to approve, execute, grant, or mode-change functions.
2. **Skills cannot widen permissions:** Custom skills (including `wordpress-draft-workflow` and `human-first-seo-writer`) can only narrow capabilities; all execution still flows through `SamExternalMcpExecutionService.invokeApprovedWrite`.
3. **Atomic single-claim:** `claimApprovedForDispatch` executes an atomic conditional `UPDATE ... WHERE status = 'approved' AND execution_state = 'approved' ... RETURNING *` before touching the network. Duplicate clicks and concurrent requests cannot dispatch twice.
4. **High-impact SEO highlighting:** Changes to `canonical_url` or `robots` set `risk_level = 'high'` and render prominent high-impact warnings in `SamWordPressApprovalDiff`.
5. **No publishing in Phase 3:** Published objects (`status !== 'draft'`) produce `proposal_only` records with no Approve or Execute buttons. Optional two-person publishing approval is deferred to Phase 4.
