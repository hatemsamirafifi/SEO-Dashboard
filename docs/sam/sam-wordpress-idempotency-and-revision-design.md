# SAM WordPress Idempotency & Revision Design (Phase 3)

**Source of truth:** `wordpress/openseo-wordpress-companion/includes/class-concurrency.php`, `includes/class-receipt-store.php`, `src/server/features/sam/mcp/SamExternalMcpApprovalRepository.ts`, `src/server/features/sam/mcp/samExternalMcpWriteExecution.ts`

## 1. Deterministic Concurrency Token

WordPress post revisions alone do **not** capture SEO metadata updates, taxonomy assignments, featured-media changes, or Elementor ownership changes. `Concurrency::build_state()` computes a canonical SHA-256 over four component hashes plus object identity/status/author:

- `content_sha256`: title, raw content, excerpt, slug
- `taxonomies_sha256`: sorted category/tag term IDs
- `seo_sha256`: active SEO plugin + explicit stored override metadata
- `builder_sha256`: detected builder + `is_elementor_managed` flag
- `concurrency_token`: SHA-256 binding `post_id`, `post_status`, `post_author`, `featured_media_id`, and all four component hashes

Every existing-draft mutation requires `expected_concurrency_token` matching the current token recomputed **inside** WordPress under a per-post MySQL advisory lock (`GET_LOCK` / `RELEASE_LOCK`).

> **Known limitation (honestly documented):** MySQL advisory locks serialize concurrent OpenSEO Companion mutations on the same post, while native WP Admin editors do not acquire that lock. Re-verifying `concurrency_token` immediately before write narrows the race window drastically, and `readback_verified` confirms post-write state, but Phase 3 cannot make WP Admin itself participate in OpenSEO's lock.

## 2. Dual-Boundary Idempotency

| Boundary                 | Storage Table                                     | Unique Constraint                 | Behavior on Replay / Conflict                                                                                                |
| ------------------------ | ------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| OpenSEO (D1/SQLite + PG) | `sam_mcp_approvals` (+ `sam_mcp_approval_events`) | `idempotency_key` (unique per op) | Atomic single-claim prevents duplicate dispatch across concurrent requests                                                   |
| WordPress Companion      | `{$wpdb->prefix}openseo_mcp_receipts`             | `(blog_id, idempotency_key)`      | Exact payload hash match → returns stored receipt with `replayed: true`; changed payload hash → rejected with conflict error |

## 3. Verified Live Behavior (`phase3-live-evidence.json`)

- `idempotentReplayVerified: true` — replaying `openseo/create-draft-post` with identical `idempotency_key` and payload returned the same `post_id` (`16`) with `replayed: true` and zero duplicate draft.
- `idempotencyConflictVerified: true` — reusing that key with a changed `title` returned `isError: true`.
- `staleTokenRejected: true` — submitting the pre-update `concurrency_token` after an edit returned `isError: true`.
- Also verified in real Chrome Playwright E2E (`e2e/sam-wordpress-write-approval.spec.ts`, `1 passed (2.4m)` — duplicate approval/execution prevention, verified receipt banner, and stale revision conflict after `/bump-draft/101`).
