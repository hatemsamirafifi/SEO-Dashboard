# SAM External MCP & WordPress Integration — Companion Plugin Decision

**Date:** 2027-01-01  
**Decision:** **YES — A minimal, GPL-2.0-or-later OpenSEO WordPress Companion Plugin IS REQUIRED before production read-only separation OR production writes.**

_(Per Phase 0 constraints, the companion plugin has NOT been implemented in Phase 0.)_

---

## 1. Evidence-Based Evaluation Matrix

Evaluated directly against `WordPress/mcp-adapter v0.7.4` and `webmastery-site-toolkit-for-mcp v3.2.2` PHP source code:

| Requirement                                                       | Adapter `v0.7.4` + Webmastery `v3.2.2`                                                                                                              | Verdict | Source Evidence                                        |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------ |
| Pure read-only WP user can read posts/pages/SEO                   | **NO** — `list-posts` requires `edit_posts`, `list-pages` requires `edit_pages`, `get-post`/`seo-analyze-post`/`get-*-metadata` require `edit_post` | **GAP** | `class-posts.php:196,208`; `class-seo.php:111,355-363` |
| Fixed ability exposure (no generic wrapper bypass)                | **PARTIAL** — Adapter default server exposes generic `mcp-adapter/execute-ability`                                                                  | **GAP** | `DefaultServerFactory.php:54-58`                       |
| Draft-only creation                                               | **NO** — `create-post` defaults to `draft` but accepts `status: publish/future/private/pending`                                                     | **GAP** | `class-posts.php:108,162-164`                          |
| Deny publishing via generic update ability                        | **NO** — `update-post` allows setting `status: publish/future` whenever caller holds `publish_posts`                                                | **GAP** | `class-posts.php:139-141,162-164`                      |
| Revision precondition (`base_revision` / `expected_modified_gmt`) | **NO** — no optimistic concurrency check exists anywhere in `includes/`                                                                             | **GAP** | Verified via grep across `includes/`                   |
| Mutation idempotency key                                          | **NO** — no server-side idempotency token / replay guard for `create-post` or `update-post`                                                         | **GAP** | Verified via grep across `includes/`                   |
| Atomic content + SEO metadata draft                               | **NO** — ability description explicitly states steps are non-atomic                                                                                 | **GAP** | `class-posts.php:220`                                  |
| Rank Math SEO metadata writes                                     | **NO** — explicitly inspect-only (`// Inspect-only: never writable`)                                                                                | **GAP** | `class-post-meta.php:54`                               |
| Elementor ownership detection & protection                        | **NO** — no `_elementor_edit_mode` guard or block/layout preservation check                                                                         | **GAP** | Verified via grep across `includes/`                   |
| Mutation reconciliation (`lookup by idempotency key`)             | **NO** — timeout post-dispatch cannot look up whether remote post was created                                                                       | **GAP** | Absent in `includes/`                                  |

---

## 2. Why Upstream Alone Is Insufficient

1. **Read-Only Privilege Escalation Dilemma:** On Webmastery `v3.2.2`, giving SAM a dedicated read-only WordPress user with only `read` fails every editorial and SEO read. Giving it `edit_posts` (Contributor/Author/Editor) grants WordPress-side write/delete powers even during Analysis Only mode.
2. **No Server-Side Editorial Guardrails:** Even with SAM-side approval policies, defense-in-depth requires WordPress itself to reject stale-revision overwrites, duplicate retried creates, Elementor `post_content` corruption, and accidental publishing through a draft/update route.
3. **No Rank Math Writes or Safe Multi-Plugin Adapter:** Rank Math is read-only in Webmastery `v3.2.2`, and Yoast/SEOPress writes are split across non-atomic calls.

---

## 3. Recommended Minimum Companion Plugin Scope (`openseo-wp-mcp-companion`)

**License:** `GPL-2.0-or-later` (WordPress-compatible; no proprietary lock-in).  
**Role:** Thin abilities layer registered **on top of** official `WordPress/mcp-adapter` (reusing its Streamable HTTP transport, session manager, and patched `HttpTransport::check_permission`).

Keep scope strictly minimal — **8 narrow abilities maximum**, gated by dedicated custom capabilities (`openseo_seo_read`, `openseo_seo_draft`, `openseo_seo_publish`):

1. `openseo/site-capabilities` (`openseo_seo_read`) — WP/Adapter/companion versions, site URL, `blog_id`, locale, timezone, active SEO plugins + versions, detected page builders, eligible CPTs.
2. `openseo/list-content` (`openseo_seo_read`) — read-only paginated listing of posts/pages/eligible CPTs with slug, status, modified_gmt, revision token, editor type (`gutenberg` / `classic` / `elementor`).
3. `openseo/get-content-seo` (`openseo_seo_read`) — read-only normalized post content + SEO fields (Rank Math, Yoast, AIOSEO, SEOPress) + internal link targets + builder ownership flag (`is_elementor_managed`).
4. `openseo/create-draft` (`openseo_seo_draft`) — **forces `post_status = 'draft'` unconditionally**, accepts `idempotency_key` (stored in `_openseo_idempotency_key` + unique lookup), applies validated SEO fields atomically where supported, rejects Elementor targets.
5. `openseo/update-draft-or-content` (`openseo_seo_draft`) — **rejects any status change to `publish`/`future`**, requires `expected_modified_gmt` (returns `409 conflict` on mismatch), rejects Elementor-managed posts, applies allowlisted SEO field patches atomically.
6. `openseo/publish-or-schedule` (`openseo_seo_publish`) — **separate capability & ability**, requires `expected_modified_gmt`, `idempotency_key`, and explicit `publish` or `future` + ISO-8601 UTC timestamp.
7. `openseo/lookup-operation` (`openseo_seo_read`) — reconciliation endpoint resolving an `idempotency_key` to remote post ID, status, modified_gmt, and permalink.
8. `openseo/upload-media-with-alt` (`openseo_seo_draft`) — optional later phase; strict MIME/size validation and alt text binding.

**Dedicated custom MCP server endpoint option:** Register an `openseo-editorial` MCP server via `McpAdapter::create_server()` exposing **only** those typed abilities directly (eliminating the generic `execute-ability` wrapper for OpenSEO-managed sites while keeping Webmastery compatibility for read-only discovery).

_(Implementation deferred until Phase 3 approval.)_
