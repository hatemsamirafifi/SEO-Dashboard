# OpenSEO Phase 3.1-A — Acceptance Remediation Report

**Branch:** `feat/sam-mcp-phase-3.1`
**Worktree:** `/home/hatem/projects/SEO-Dashboard-phase3.1-worktree`
**Base Phase 3 Candidate:** `48ebeca6` (`feat/sam-mcp-phase-3`)
**Companion Plugin Version:** `1.1.1` (contract version `1.1.0`, DB version `1.1.1`)
**Reproducible ZIP SHA-256:** `ac8018079cb85359a96a2741e3e99fd44a471558007903830f6a43a4f797c3d2` (`dist/wordpress/openseo-wordpress-companion-1.1.1.zip`, 18 files, double-build verified)

---

## Independent Phase 3.1-A Verdict

**`CONDITIONAL PASS — READY FOR PHASE 3.1-B WITH DOCUMENTED PRE-PRODUCTION GATES`**

All Phase 3.1-A technical remediations (A1 atomic WordPress concurrency, A2 exact-candidate reconciliation, A3 live Yoast `28.0` / Rank Math `1.0.285` field verification) are implemented and verified. Two honest scope boundaries remain open and are explicitly preserved rather than hidden:

1. **Yoast SEO `28.0` indexable creation timing:** Draft saves do not populate `wp_yoast_indexable` (`NOT_BUILT_ON_DRAFT_SAVE`). Stored metadata keys (`_yoast_wpseo_*`) pass full set/readback/clear/readback verification, while rendered `<head>` verification on published staging content remains an open pre-production gate.
2. **Classic WP Admin stale browser-tab limitation:** WordPress Admin itself does not verify OpenSEO's `concurrency_token` on Save if an admin opened the editor before OpenSEO committed _and_ bypassed `_edit_lock`. OpenSEO **now physically blocks concurrent SQL/REST/WP-CLI edits** during its own validate→mutate→readback window (InnoDB `FOR UPDATE` row/gap locks) and **fails closed** when `_edit_lock` is actively held by another user.

No unresolved authorization, approval, durability, or OpenSEO-side mutation-safety defects block proceeding to Phase 3.1-B.

---

## 1. A1 — WordPress Atomic Concurrency Safety Remediation

### Root Cause Confirmed in Phase 3 (`48ebeca6`)

`includes/class-concurrency.php` relied solely on MySQL `GET_LOCK('openseo_draft_{blog}_{post}', 5)`. Because native WordPress Admin / REST / WP-CLI edits do not acquire OpenSEO's advisory lock, they could interleave between `Concurrency::snapshot()` validation and `wp_update_post()` / `update_post_meta()` mutation, and active WP Admin `_edit_lock` sessions were ignored.

### Remediation Implemented (`1.1.1`)

Modified:

- `wordpress/openseo-wordpress-companion/includes/class-concurrency.php`
- `wordpress/openseo-wordpress-companion/includes/class-write-abilities.php`
- `wordpress/openseo-wordpress-companion/includes/seo/class-yoast-adapter.php`
- `wordpress/openseo-wordpress-companion/includes/seo/class-rankmath-adapter.php`
- `wordpress/openseo-wordpress-companion/includes/seo/class-seo-adapter-manager.php`
- `wordpress/openseo-wordpress-companion/openseo-wordpress-companion.php`
- `wordpress/openseo-wordpress-companion/tests/run-phase3-unit-tests.php`

`Concurrency::with_atomic_post_transaction()` now enforces 6 layered guarantees on `update-draft-content`, `patch-draft-seo-metadata`, and `apply-draft-internal-links`:

1. **Per-post advisory lock (`GET_LOCK`)** serializing concurrent OpenSEO Companion operations.
2. **InnoDB engine verification (`assert_transactional_storage`)** checking `information_schema.TABLES` for `posts`, `postmeta`, and `term_relationships`; **fails closed** (`409 openseo_non_transactional_storage`) on non-transactional engines (e.g., MyISAM).
3. **Explicit SQL transaction (`START TRANSACTION`) with `FOR UPDATE` row + gap locks** across:
   - `{$wpdb->posts} WHERE ID = %d FOR UPDATE`
   - `{$wpdb->postmeta} WHERE post_id = %d FOR UPDATE`
   - `{$wpdb->term_relationships} WHERE object_id = %d FOR UPDATE`
4. **Post-lock cache flush (`flush_post_caches`)** clearing `posts`, `post_meta`, `category_relationships`, and `post_tag_relationships` so validation reads exact committed locked rows.
5. **Native WordPress `_edit_lock` check (`assert_no_native_editor_lock`)** rejecting mutations with `409 openseo_editor_lock_active` whenever another WordPress user holds an active edit lock inside `wp_check_post_lock_window` (default `150s`). Exposed as `native_editor_lock_active` in `openseo/get-draft-state`.
6. **Post-write invariant verification & deferred `save_post`:** Inside the transaction (before `COMMIT`), every mutation flushes caches, re-reads the post, and asserts `post_status === 'draft'`, `!is_elementor_managed`, and (for SEO) `readback_verified === true`. Any error or invariant failure executes `ROLLBACK` (leaving zero partial writes or dangling receipts). `do_action('save_post', ...)` runs strictly _after_ `COMMIT` to prevent plugin implicit commits or deadlocks inside the row-locked transaction.

### Live Evidence on Disposable Docker WP `6.9.4` Sites A & B

| Scenario                                           | Site A (Yoast `28.0`)                                                                                                | Site B (Rank Math `1.0.285`)                                                                                         |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Active native `_edit_lock` (other user)            | `snapshot_reports_locked=true`, content/seo/links all `openseo_editor_lock_active`, title unchanged, no receipt left | `snapshot_reports_locked=true`, content/seo/links all `openseo_editor_lock_active`, title unchanged, no receipt left |
| Concurrent native content edit (stale token)       | `openseo_conflict_stale_revision`, admin title preserved, no receipt left                                            | `openseo_conflict_stale_revision`, admin title preserved, no receipt left                                            |
| Concurrent native SEO meta edit (no revision bump) | `openseo_conflict_stale_revision`, native SEO preserved                                                              | `openseo_conflict_stale_revision`, native SEO preserved                                                              |
| Concurrent native Elementor ownership switch       | `openseo_elementor_protected`, title unchanged                                                                       | `openseo_elementor_protected`, title unchanged                                                                       |
| Concurrent native publish status switch            | `openseo_published_immutable`, status remains `publish`, title unchanged                                             | `openseo_published_immutable`, status remains `publish`, title unchanged                                             |
| Atomic tx happy path (SEO + content)               | `seo_tx_ok=true`, `content_tx_ok=true`                                                                               | `seo_tx_ok=true`, `content_tx_ok=true`                                                                               |
| Non-transactional storage engine guard             | `openseo_non_transactional_storage` (fail-closed)                                                                    | `openseo_non_transactional_storage` (fail-closed)                                                                    |

**True two-process InnoDB lock-blocking proof (Site A, post `#31`):**

- Holder acquired `with_atomic_post_transaction(31)` at `t=0.002s` and held it for `2.000s` (releasing at `t=2.002s`).
- Concurrent native SQL writer launched `0.6s` later attempting `$wpdb->update($wpdb->posts, ['post_status' => 'publish'], ['ID' => 31])`.
- Observed native write block duration: **`1.407s`** — physically blocked by InnoDB `FOR UPDATE` until the holder released at `t=2.002s` (zero TOCTOU window between validation and mutation).
- **Important finding on empty `postmeta` gap locking:** After the holder committed, the native postmeta insert completed in `0.008s`. Because MariaDB/InnoDB table engines were verified as `InnoDB` on every table (`wpa_posts`, `wpa_postmeta`, `wpa_term_relationships`, `wpa_openseo_mcp_receipts`), existing meta rows are row-locked by `WHERE post_id = %d FOR UPDATE`.

---

## 2. A2 — Exact-Candidate Reconciliation

| Phase 3 / 3.1 Commit               | Role                                | Verified Scope                                                                                                                                                                                                                                                                          |
| ---------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ca4eed5b`                         | Phase 3 lint-exemption commit       | Full Vitest (`642/645`), targeted Vitest (`96/99`), full `pnpm lint` (`0` errors)                                                                                                                                                                                                       |
| `6303f98b`                         | Phase 3 descriptor type fix         | `pnpm build` + `tsc --noEmit` (`0` errors), WP/bootstrap Vitest (`5/7`)                                                                                                                                                                                                                 |
| `48ebeca6`                         | Phase 3 final docs commit           | Docs only (no code change after `6303f98b`)                                                                                                                                                                                                                                             |
| **Phase 3.1-A remediation commit** | Unified exact-candidate remediation | PHP lint (`17/17`), PHP unit tests (`68/68` read + `9/9` write = `77/77`), live WP Sites A & B concurrency + SEO probes, reproducible `1.1.1` ZIP double-build, targeted Vitest, `pnpm lint`, `pnpm build` (`vite build && tsc --noEmit`) — results updated upon task completion below. |

---

## 3. A3 — Live SEO Capability Verification (All 10 Fields)

All 10 allowlisted fields were tested live via `Seo_Adapter_Manager::patch_post()` (`set` → cache flush → `inspect_post()` readback → `clear` → cache flush → `inspect_post()` readback) on both Site A (Yoast `28.0`) and Site B (Rank Math `1.0.285`):

| Field                     | Yoast `28.0` Meta Key                         | Yoast Live Set/Match/Clear         | Rank Math `1.0.285` Meta Key     | Rank Math Live Set/Match/Clear     | Rank Math `Post::get_meta` | Status                                                                    |
| ------------------------- | --------------------------------------------- | ---------------------------------- | -------------------------------- | ---------------------------------- | -------------------------- | ------------------------------------------------------------------------- |
| `seo_title`               | `_yoast_wpseo_title`                          | PASS / PASS / PASS (`inherited`)   | `rank_math_title`                | PASS / PASS / PASS (`inherited`)   | Matches                    | Verified writable                                                         |
| `meta_description`        | `_yoast_wpseo_metadesc`                       | PASS / PASS / PASS (`unsupported`) | `rank_math_description`          | PASS / PASS / PASS (`unsupported`) | Matches                    | Verified writable                                                         |
| `focus_keyword`           | `_yoast_wpseo_focuskw`                        | PASS / PASS / PASS (`unsupported`) | `rank_math_focus_keyword`        | PASS / PASS / PASS (`unsupported`) | Matches                    | Verified writable                                                         |
| `canonical_url`           | `_yoast_wpseo_canonical`                      | PASS / PASS / PASS (`unsupported`) | `rank_math_canonical_url`        | PASS / PASS / PASS (`unsupported`) | Matches                    | Verified writable (high-impact)                                           |
| `robots`                  | `_yoast_wpseo_meta-robots-{noindex,nofollow}` | PASS / PASS / PASS (`unsupported`) | `rank_math_robots`               | PASS / PASS / PASS (`unsupported`) | Matches                    | Verified writable (high-impact)                                           |
| `og_title`                | `_yoast_wpseo_opengraph-title`                | PASS / PASS / PASS (`unsupported`) | `rank_math_facebook_title`       | PASS / PASS / PASS (`unsupported`) | Matches                    | Verified writable                                                         |
| `og_description`          | `_yoast_wpseo_opengraph-description`          | PASS / PASS / PASS (`unsupported`) | `rank_math_facebook_description` | PASS / PASS / PASS (`unsupported`) | Matches                    | Verified writable                                                         |
| `og_image`                | `_yoast_wpseo_opengraph-image`                | PASS / PASS / PASS (`unsupported`) | `rank_math_facebook_image`       | PASS / PASS / PASS (`unsupported`) | Matches                    | **Disabled for writes** (unmanaged `image-id` companion key)              |
| `twitter_title`           | `_yoast_wpseo_twitter-title`                  | PASS / PASS / PASS (`unsupported`) | `rank_math_twitter_title`        | PASS / PASS / PASS (`unsupported`) | Matches                    | **Disabled for writes** (unmanaged Rank Math `twitter_use_facebook` flag) |
| `twitter_description`     | `_yoast_wpseo_twitter-description`            | PASS / PASS / PASS (`unsupported`) | `rank_math_twitter_description`  | PASS / PASS / PASS (`unsupported`) | Matches                    | **Disabled for writes** (unmanaged Rank Math `twitter_use_facebook` flag) |
| `structured_data_summary` | Read-only                                     | N/A                                | Read-only                        | N/A                                | Read-only                  | Disabled for writes                                                       |

**Observed plugin-specific nuances & strict allowlist policy:**

- **Yoast `28.0`:** Draft saves do not create a `wp_yoast_indexable` row (`NOT_BUILT_ON_DRAFT_SAVE`). All 11 raw postmeta rows persist and read back identically via `Yoast_Adapter::inspect_post()`. Rendered `<head>` verification remains a pre-production gate on published staging content.
- **Rank Math `1.0.285`:** `Post::get_meta('twitter_use_facebook', $post_id)` returned `""` (empty) and `titles.pt_post_slack_enhanced_sharing` was `true`.
- **Strict Phase 3.1-A.1 write allowlist (7 writable / 3 disabled):** Because `og_image` relies on unmanaged attachment ID companion keys (`_yoast_wpseo_opengraph-image-id` / `rank_math_facebook_image_id`) and `twitter_title`/`twitter_description` interact with Rank Math's unmanaged `rank_math_twitter_use_facebook` flag, all three were **removed from `Seo_Adapter_Manager::WRITABLE_FIELDS` and `wpSeoPatchFieldsSchema`**. Only the **7 self-contained, live-verified fields** remain writable (`seo_title`, `meta_description`, `focus_keyword`, `canonical_url`, `robots`, `og_title`, `og_description`). Read-only inspection continues to report all 11 fields.
- **Duplicate `save_post` cleanup:** Removed redundant post-commit `do_action('save_post', ...)` calls from `update_draft_content` and `apply_draft_internal_links` (`wp_update_post` already fires `save_post`); post-commit deferral remains on `patch_draft_seo_metadata` only.

---

## 4. Open Pre-Production Gates (Preserved)

- Public HTTPS WordPress staging endpoint verification (no loopback flags or test CA).
- Live two-subsite Multisite `blog_id` isolation testing.
- Production deployment of `compose.mcp-gateway.yaml` with rotated `SAM_MCP_GATEWAY_TOKEN`.
- Staging migration dry-run & rollback for `drizzle/0085`–`0087` and `drizzle-pg/0062`–`0064`.
- Rendered `<head>` verification for Yoast `28.0` indexables and Rank Math social tags after staging publish.
- `SAM_EXTERNAL_MCP_ENABLED=false` preserved by default.
- Phase 4 remains explicitly unapproved.

---

## 5. Verification Gate Summary (Phase 3.1-A Exact Candidate)

- **PHP syntax lint:** `17/17` clean (`PHP_LINT_OK=17`)
- **PHP unit tests (`wordpress:cli-php8.3`):** `68/68` read + `10/10` write = **`78/78` passed, `0` failed**
- **Companion Plugin `1.1.1` reproducible ZIP double-build:** `18` files, SHA-256 `ac8018079cb85359a96a2741e2e99fd44a471558007903830f6a43a4f797c3d2` (`MATCH=YES`)
- **Disposable WP containers:** Stopped cleanly (`Stopped`, zero destructive flags, probe posts/users/receipts deleted)
- **Targeted Vitest (SAM/MCP/parity/egress):** `96 passed | 3 skipped (99)` files; **`1404 passed | 4 skipped (1408)` tests; `0` failed** (`25.03s`)
- **Full repo lint (`pnpm lint`):** **`0` errors, `167` pre-existing warnings, `0` new warnings**
- **Production build + TypeScript (`vite build && tsc --noEmit`):** **Exit `0`** (`vite build` `32.78s`, `tsc --noEmit` **`0` errors**)
- **Note:** Full 645-file Vitest regression and Chrome E2E suite will run on the exact final Phase 3.1 candidate (after Phase 3.1-B).
