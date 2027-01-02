# OpenSEO Phase 3.2 — WordPress Companion 1.1.1 Live Verification Report (P3.2-T04)

**Companion Plugin Version:** `1.1.1` (contract `1.1.0`, DB `1.1.1`)
**Reproducible ZIP SHA-256:** `ac8018079cb85359a96a2741e2e99fd44a471558007903830f6a43a4f797c3d2` (18 files, verified match in Phase 3.2 worktree)
**Disposable Sites Tested:**

- **Site A:** `http://127.0.0.1:18081` — WordPress `6.9.4`, PHP `8.3`, `openseo-wordpress-companion` `1.1.1`, `mcp-adapter` `0.7.4`, **Yoast SEO `28.0`**, **Elementor `4.4.6`**
- **Site B:** `http://127.0.0.1:18082` — WordPress `6.9.4`, PHP `8.3`, `openseo-wordpress-companion` `1.1.1`, `mcp-adapter` `0.7.4`, **Rank Math `1.0.285`**

---

## 1. PHP Syntax & Unit Tests (`wordpress:cli-php8.3`)

- **Syntax lint (`php -l`):** `17/17` files clean (`PHP_LINT_OK=17`).
- **Read-only unit tests (`tests/run-unit-tests.php`):** **`68 passed, 0 failed`**.
- **Phase 3 write/concurrency unit tests (`tests/run-phase3-unit-tests.php`):** **`10 passed, 0 failed`**.
- **Combined total:** **`78 passed, 0 failed`**.

---

## 2. Live 9 Read Abilities & Role Isolation Probe (Sites A & B)

Executed via the real pinned gateway (`docker/sam-mcp-gateway/server.mjs`) with fresh disposable Application Passwords (`p32-disposable-verify`, revoked immediately afterward):

- **Exposed read tools:** Strictly `9` on both Site A and Site B:
  `openseo-get-content`, `openseo-get-media`, `openseo-get-seo-metadata`, `openseo-get-site-identity`, `openseo-inspect-builder`, `openseo-inspect-internal-links`, `openseo-list-content`, `openseo-list-media`, `openseo-list-taxonomies`.
- **Companion versions reported:** `1.1.1` on both Site A and Site B.
- **Reader scopes verified strictly read-only:** `read_public: true`, `read_private: false`, `create_draft: false`, `edit_draft: false`, `edit_draft_seo: false`, `edit_others_drafts: false`.
- **All 9 read abilities passed:** public post listing (`4` Site A / `3` Site B), content fetch (EN/AR), taxonomies, media list + media item get, SEO metadata inspection (Yoast & Rank Math), Elementor ownership detection (`true` on post `#10`), and internal links inspection.
- **Access denials verified:** Draft (`#13`), private (`#14`), and password-protected (`#15`) posts denied to reader; subscriber (`sam_denied_a`) rejected at MCP transport layer.
- **Simultaneous site isolation:** Generic MCP + Site A + Site B ran concurrently with strict origin separation (no Site A payload contained Site B URL or vice-versa).

---

## 3. Live Draft-Write, SEO, Receipts & Protection (`samWordPressLiveWriteGateway.integration.test.ts`)

**Result:** **`1 passed` (`2632ms`)** through the real pinned gateway:

- **Endpoint separation:** Read server exposes `9` tools; Write server exposes `17` tools; reader identity rejected on `/openseo-mcp/v1/write`; writer identity rejected on native REST `POST /wp-json/wp/v2/posts` (`403`).
- **Draft creation & Arabic/Gutenberg fidelity:** Created Arabic draft post `#32` and draft page `#33` on Site A (Yoast `28.0`), and draft post `#20` on Site B (Rank Math `1.0.285`). All `readback_verified: true`.
- **Idempotency & receipts:** Replay with identical key returned same post ID with `replayed: true` (zero duplicate); reused key with mutated title conflicted cleanly; `openseo-get-mutation-receipt` returned `status: "succeeded"`.
- **7 verified writable SEO fields intact:** `seo_title`, `meta_description`, `focus_keyword`, `canonical_url` (flagged `high_impact_changes`), `robots` (flagged `high_impact_changes`), `og_title`, `og_description`. Unmanaged keys (`og_image`, `twitter_title`, `twitter_description`, `structured_data_summary`) remain disabled for writes.
- **Protection gates verified:** Stale concurrency token rejected; Elementor page (`#10`) rejected; published post (`#6`) rejected for both content and SEO writes; cross-origin gateway forward rejected (`400 INVALID_ENDPOINT`); gateway outage failed closed with zero direct fallback.

---

## 4. Classic WordPress Stale-Editor Reassessment Probe (Site A, Post `#36`)

A dedicated live probe simulated an admin holding an open Classic Editor tab (`T0`) while OpenSEO committed a mutation (`T1`):

| Step | Action                                                                            | Observed Result                                                                                                                                                                                                                                                             |
| ---- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Admin holds active `_edit_lock`                                                   | `native_editor_lock_active: true`; OpenSEO write **blocked** with `"A WordPress editor currently holds an active edit lock on this draft. Wait until they finish, refresh state, and re-approve."`                                                                          |
| 2    | `_edit_lock` released; OpenSEO commits `T1`                                       | `readback_verified: true` (`"P32 OpenSEO Committed T1"`)                                                                                                                                                                                                                    |
| 3    | Stale Classic Editor tab submits `wp_update_post` carrying `T0` (no `_edit_lock`) | WordPress allows save (`update_error: null`), head title reverts to `"P32 Stale Probe T0"`, **`revision_count: 2`**, and OpenSEO's `T1` mutation **IS preserved in WordPress revisions** (revision `#37: "P32 OpenSEO Committed T1"`, revision `#38: "P32 Stale Probe T0"`) |
| 4    | Subsequent OpenSEO write using `T1` token                                         | **Blocked** (`isError: true`): `"Draft state changed since approval. Refresh and re-approve."`                                                                                                                                                                              |

### Remaining Limitation & Impact

- **Boundary:** Native Classic WordPress Admin does not validate OpenSEO's `concurrency_token` if a browser tab was opened before OpenSEO committed _and_ `_edit_lock` is absent or bypassed.
- **Mitigation & recoverability:** OpenSEO blocks edits while `_edit_lock` is held, physically blocks concurrent SQL/REST/WP-CLI writes during its atomic `FOR UPDATE` transaction window, fails closed on any subsequent OpenSEO write after a classic overwrite, and **WordPress preserves OpenSEO's committed `T1` state in post revisions** (`#37`) so editors can recover cleanly with zero permanent data loss.

---

## 5. Browser E2E Verification (Isolated Live-Fixture Gateway)

- `e2e/sam-wordpress-read.spec.ts`: **`1 passed` (`36.0s`)** — EN/AR/Elementor inspection, scope isolation, truthful `connected` badge, gateway outage fail-closed.
- `e2e/sam-wordpress-write-approval.spec.ts`: **`1 passed` (`40.0s`)** — Approval Mode, diff & high-impact review, reject/approve/execute, duplicate & stale revision protection, published `proposal_only`, RTL, gateway outage _(note: initial run timed out on 30s cold-start `waitForURL` before passing cleanly on retry)._

---

## 6. Post-Test Cleanup & Credential Revocation

- **Revoked Application Passwords:** `6/6` `p32-disposable-verify` passwords deleted across all 6 test users on Sites A & B (`REMAINING=0`).
- **Temporary probe posts removed:** Site A `#32`, `#33`, `#36`; Site B `#20` (all deleted via `--force`).
- **Credential artifact deleted:** `tests/fixtures/wordpress-mcp/artifacts/phase3-runtime-credentials.json` removed.
- **Disposable Docker containers stopped cleanly (no `-v`):** `openseo-wp-mcp-phase0-db`, `openseo-wp-mcp-phase0-site-a`, `openseo-wp-mcp-phase0-site-b` all `Exited (0)`.

---

## 7. Unprovisioned Pre-Production Prerequisites (Honestly Open)

The following items require dedicated authorized staging resources and were **not** executed on local disposable Docker sites:

1. **Public HTTPS WordPress staging endpoint** verification (real TLS cert, no loopback flags or `testCa`).
2. **Live two-subsite WordPress Multisite** `blog_id` isolation verification.
3. **Rendered `<head>` SEO verification** after staging publish for Yoast `28.0` indexables and Rank Math social tags (draft saves do not populate `wp_yoast_indexable`).
4. **Production gateway deployment** (`compose.mcp-gateway.yaml`) with freshly rotated `SAM_MCP_GATEWAY_TOKEN`.
5. **Staging database migration dry-run & rollback** for `drizzle/0085`–`0087` and `drizzle-pg/0062`–`0064`.
