# SAM External MCP & WordPress Integration — Phase 0 Upstream Verification

**Date:** 2027-01-01  
**Method:** Read-only GitHub API metadata, WordPress.org Plugin API metadata, SHA-256 artifact checksum verification, direct PHP source inspection, and security advisory review.

---

## 1. Upstream Artifact & Provenance Matrix

| Component                                      | Pinned Version                                   | Commit / Tag SHA                                                                                   | Published (UTC)              | License            | WP Min                                         | PHP Min | SHA-256 Digest                                                                                             |
| ---------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------ | ---------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------- |
| `WordPress/mcp-adapter`                        | `v0.7.4`                                         | `c1eff3f6f039f8ec76b5a20961a1733e8f59a13f`                                                         | `2026-12-16T13:27:09Z`       | `GPL-2.0-or-later` | `6.9`                                          | `7.4`   | `b545c691a04644d8e938a24d6995881ec9a7bf256a2078502f7f258cd9ef147f` (**verified vs GitHub release digest**) |
| `DanielBoring/webmastery-site-toolkit-for-mcp` | `v3.2.2`                                         | tag `ce7831b37ae77470562ea09b39d0a8904521832b` → commit `16e05875921a5ca44e74a57f53c3962beaa417c6` | `2026-12-18T21:18:50Z`       | `GPL-2.0+`         | `6.9`                                          | `8.0`   | `04b59b657b668d3849b8adf836779a8a5d70a588d1e09dd85ddd7de0a9de3247` (**verified vs GitHub release digest**) |
| `seo-by-rank-math`                             | `1.0.285`                                        | WP.org archive                                                                                     | `2026-12-14`                 | GPLv2+ (WP.org)    | `6.7`                                          | `7.4`   | `ff732a4a30c3947122bbe83417573a5c48d39c26b6c627e46f955abba46dbbc4`                                         |
| `elementor`                                    | `4.4.6`                                          | WP.org archive                                                                                     | `2026-12-30`                 | GPLv3 (WP.org)     | `6.8`                                          | `7.4`   | `b0d03f4cad10bfedd5b77842f083e4cecc2c28c39566afa93adb808135259be3`                                         |
| `wordpress-seo` (Yoast SEO)                    | `28.0` (latest `29.1`, `28.9` require WP `7.0+`) | WP.org archive                                                                                     | `28.0` (latest `2026-12-14`) | `GPL v3`           | **`6.8`** (`28.0`) / **`7.0`** (`28.9`/`29.1`) | `7.4`   | `348ac1e90fc5a1e50b716757728e2d6300918b3c8a0795d84e264f23cbf3776f` (`28.0`)                                |

> **Compatibility Finding (Yoast SEO):** Both Yoast SEO `29.1` and `28.9` declare `Requires at least: 7.0` in `wp-seo.php` and WP.org metadata. A WordPress `6.9.4` site cannot install Yoast `28.9`/`29.1` without upgrading WordPress to `7.0+` or pinning an older Yoast release. For production WordPress compatibility planning, document **WP `6.9+`** for the MCP Adapter + Webmastery core floor and **WP `7.0+`** for current Yoast SEO releases.

---

## 2. Direct PHP Source Inspection — `WordPress/mcp-adapter` `v0.7.4`

- **Default server route (`includes/Servers/DefaultServerFactory.php:45-47`):**
  - `server_id`: `'mcp-adapter-default-server'`
  - `server_route_namespace`: `'mcp'` _(note: the docblock on line 76 still says `'mcp-adapter/v1'`, which is stale)_
  - `server_route`: `'mcp-adapter-default-server'`
  - Effective REST endpoint: `/wp-json/mcp/mcp-adapter-default-server` (and plain permalink `/?rest_route=/mcp/mcp-adapter-default-server`).
- **Default wrapper tools (`DefaultServerFactory.php:54-58`):**
  - `mcp-adapter/discover-abilities`
  - `mcp-adapter/get-ability-info`
  - `mcp-adapter/execute-ability`
- **HTTP methods (`includes/Transport/HttpTransport.php:66`):** `POST`, `GET` (reserved for future SSE), `DELETE` (session termination).
- **Session header (`HttpRequestContext.php:77`, `HttpRequestHandler.php:172`):** Uses `Mcp-Session-Id` header on initialization and subsequent requests.
- **Protocol versions (`includes/Core/McpVersionNegotiator.php:35-70`):**
  - Native schemas (`SUPPORTED_PROTOCOL_VERSIONS`): `2026-07-28`, `2025-11-25`.
  - Legacy negotiated via `2025-11-25` schema (`LEGACY_PROTOCOL_VERSIONS`): `2025-06-18`, `2024-11-05`.
  - Excluded deliberately: `2025-03-26` (requires JSON-RPC batching, which Adapter rejects).
  - `PROTOCOL_VERSION_HEADER_SINCE` deprecated in `0.7.4` (after init, requests without header use negotiated version).
- **Authentication & permission enforcement (`HttpTransport.php:80-140`):**
  - Default capability filter `mcp_adapter_default_transport_permission_user_capability` defaults to `'read'`.
  - Any custom transport permission callback returning `WP_Error` or throwing `\Throwable` **fails closed (`return false`)** — confirming `GHSA-7x77-5r4r-q4rf` is patched in `v0.7.4`.

---

## 3. Direct PHP Source Inspection — `webmastery-site-toolkit-for-mcp` `v3.2.2`

- **Ability namespace:** `webmastery-site-toolkit-for-mcp/*` (NOT `webmastery/*`).
- **Critical Permission Model Finding:**
  - `includes/class-posts.php:196` (`list-posts`) requires `edit_posts`; `list-pages` requires `edit_pages`.
  - `includes/class-posts.php:208` (`get-post` / `get-page`) requires `edit_post` on the target object.
  - `includes/class-seo.php:111, 355-363` (`seo-analyze-post`, `get-yoast-metadata`, `get-seopress-metadata`, `get-rankmath-metadata`, `get-aioseo-metadata`) ALL require `edit_post` on `post` or `page`.
  - **Impact:** A pure `read`-only WordPress user (only `read` capability) can connect to MCP Adapter transport, **but is denied every Webmastery post, page, and SEO read ability**. Conversely, granting `edit_posts` enables Webmastery reads _and_ unlocks WordPress content creation/editing/deletion unless constrained by a custom capability/companion plugin.
- **Write-Safety Gaps Verified in Source (`class-posts.php`, `class-post-meta.php`, `class-post-scheduling.php`):**
  - **No revision precondition** (`base_revision` / `expected_modified` absent across `includes/`).
  - **No request idempotency key** (absent across `includes/`; `IDEMPOTENT_WRITE` is only an MCP annotation flag on `update-post-meta`, `set-featured-image`, plugin activation, menus).
  - **No draft-only enforcement:** `create-post` and `update-post` accept `status` enum `['draft', 'publish', 'pending', 'private', 'future']`. Users with `publish_posts` can publish via `update-post`.
  - **Non-atomic metadata writes:** Ability description explicitly warns _"Create a draft, write metadata with update-post-meta, then publish; the steps are not atomic."_
  - **Rank Math:** Explicitly inspect-only (`class-post-meta.php:54`: _"Inspect-only: never writable and never a generic get-post-meta grant."_).
  - **Yoast / SEOPress:** Allowlisted keys are writable via `update-post-meta`; `get-yoast-metadata` explicitly returns `unsupported` for `generated_head`.
  - **Elementor:** Zero Elementor-specific handling found in `includes/`.
- **Admin surface exposed by Webmastery (must remain blocked in SAM):** `activate-plugin`, `deactivate-plugin`, `plugin-audit`, `security-audit`, `database-health`, `user-access-audit`, `list-users`, `get-user`, `get-cron-status`, `list-themes`, `bulk-publish-posts`, `bulk-trash-posts`, `delete-*`, `restore-*`.

---

## 4. Security Advisories Summary

| Package                                        | Advisory                                                                                                                                         | Severity          | Status on Pinned Version                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- | ----------------------------------------------------------------------------------------- |
| `WordPress/mcp-adapter`                        | **`GHSA-7x77-5r4r-q4rf`** (authorization bypass via `WP_Error`/exception in `HttpTransport::check_permission()` falling back to `read`)          | High (`CVSS 8.1`) | **Patched in `0.5.0+`** — verified fail-closed in `v0.7.4` `HttpTransport.php:90-108`     |
| `DanielBoring/webmastery-site-toolkit-for-mcp` | None published on GitHub Security Advisories or public CVE/WPMonitor search as of `2027-01-01`                                                   | —                 | No known CVE; ongoing risk is privileged capability surface if broad WP roles are used    |
| Third-party WP MCP plugins (context)           | `CVE-2026-96524`/`96525`/`121576`/`159313` (AtlasAiDev), `CVE-2026-15015` (MountDev), `CVE-2026-110732` (AI Engine), `CVE-2026-109382` (WSP MCP) | High–Critical     | Not used in this architecture; reinforce why strict auth + official Adapter are preferred |
