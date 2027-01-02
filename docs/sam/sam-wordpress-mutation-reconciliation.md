# SAM WordPress Mutation Reconciliation Design (Phase 3)

**Source of truth:** `src/server/features/sam/mcp/samExternalMcpWriteExecution.ts`, `src/server/features/sam/mcp/SamExternalMcpApprovalRepository.ts`, `wordpress/openseo-wordpress-companion/includes/class-receipt-store.php`

## 1. Failure & Transaction Boundary Rule

OpenSEO **never** holds a D1/SQLite or PostgreSQL database transaction open across a remote MCP HTTP call. A local database rollback does not roll back a committed WordPress write.

Instead, execution proceeds in three separate atomic phases:

1. **Pre-dispatch claim (local atomic write):** `claimApprovedForDispatch` transitions `status: approved → consumed` (single-claim) and `execution_state: approved → dispatching` before any outbound network call.
2. **Remote dispatch (no DB lock):** Sends the validated request through `docker/sam-mcp-gateway` to WordPress `/openseo-mcp/v1/write`. WordPress persists the receipt in `{$wpdb->prefix}openseo_mcp_receipts` keyed by `(blog_id, idempotency_key)` and performs readback verification.
3. **Post-dispatch recording (local write):**
   - Verified success (`readback_verified: true`) → `execution_state = succeeded`, stores `remote_object_id`, `remote_receipt_id`, `after_concurrency_token`, and `verification_status = verified`.
   - Deterministic rejection (`isError: true` with known non-ambiguous rejection code such as `openseo_revision_conflict`, `openseo_elementor_protected`, `openseo_forbidden`, etc.) → `execution_state = failed` (or `stale` on revision mismatch) with typed `error_code`.
   - Ambiguous network error / timeout / process restart / missing receipt after dispatch → `execution_state = outcome_unknown`. **No blind retry is permitted.**

## 2. Explicit Reconciliation Flow (`reconcileWriteOperation`)

When an approval record is in `outcome_unknown` or stuck in `dispatching`, an authorized human triggers **Reconcile** (`reconcileWordPressProposalFn`):

1. Re-validates org/project/owner scope, connection health, credential version, and gateway availability.
2. Transitions the record to `reconciling`.
3. Calls the non-mutating read helper `openseo/get-mutation-receipt` through the same pinned gateway with the stored `idempotency_key`.
4. Resolves state strictly from the remote receipt:
   - Receipt `found: true` and `status: "succeeded"` → records `remote_object_id`, `remote_receipt_id`, `after_concurrency_token`, `execution_state = succeeded`, `verification_status = verified`.
   - Receipt `found: true` and `status: "failed"` → records `execution_state = failed` with the WordPress `error_code`.
   - Receipt `found: false` → marks `outcome_unknown` (or operator may inspect WordPress and cancel/re-propose with a fresh approval and idempotency key).
5. Appends an immutable audit entry to `sam_mcp_approval_events` and emits lifecycle telemetry on `samTraceBus`.
