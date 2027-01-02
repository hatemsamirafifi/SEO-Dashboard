# OpenSEO WordPress Companion — Architecture (Phase 2)

**Date:** 2027-01-02  
**Plugin:** `OpenSEO WordPress Companion` (`openseo-wordpress-companion`)  
**Version:** `1.0.0` (Contract Version `1.0.0`)  
**License:** `GPL-2.0-or-later`  
**Compatibility Floor:** WordPress `6.9+`, PHP `8.0+`, Official WordPress MCP Adapter `0.7.4+`

---

## 1. Design Principles

1. **Zero fork of MCP Adapter:** Built strictly on top of the unmodified official `WordPress/mcp-adapter` (`v0.7.4+`) and WordPress core Abilities API.
2. **No Webmastery dependency:** Operates completely independently of Webmastery Site Toolkit (`HTTP_WITHOUT_WEBMASTERY=200` verified live on WordPress `6.9.4`).
3. **No duplicate MCP protocol server:** Delegates Streamable HTTP transport, session lifecycle, JSON-RPC framing, and tool naming sanitization to `WP\MCP\Transport\HttpTransport` and `WP\MCP\Core\McpAdapter`.
4. **Dedicated least-privilege MCP server:** Registers server ID `openseo-read-v1` at namespace `openseo-mcp/v1`, route `mcp` (`/wp-json/openseo-mcp/v1/mcp` and plain-permalink `/?rest_route=/openseo-mcp/v1/mcp`), exposing **only** the 9 explicitly registered `openseo/*` read abilities — never `mcp-adapter/execute-ability`, `mcp-adapter/discover-abilities`, or `elementor/*`.
5. **Zero side effects or outbound requests:** No write/draft/update/publish/delete APIs, no SQL, no filesystem writes, no `do_shortcode`, and no outbound HTTP (`wp_remote_*` / `curl_init`) calls.

---

## 2. Plugin Layout (`wordpress/openseo-wordpress-companion/`)

| File                                         | Responsibility                                                                                                                                                                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openseo-wordpress-companion.php`            | GPL-2.0-or-later plugin header, version/contract constants, graceful PHP `8.0+` / WP `6.9+` / Abilities API / MCP Adapter dependency notices, activation/deactivation hooks, bootstrap.                                                     |
| `includes/class-permissions.php`             | `openseo_seo_reader` role lifecycle, `openseo_mcp_read` & optional `openseo_mcp_read_private` capabilities, multisite blog-membership & super-admin explicit-grant checks, public post-type allowlist, object-level visibility enforcement. |
| `includes/class-ability-registry.php`        | Explicit allowlist accepting strictly `openseo/[a-z0-9-]+` slugs and registering the `openseo-read` ability category.                                                                                                                       |
| `includes/class-mcp-server.php`              | Hooks `wp_abilities_api_categories_init`, `wp_abilities_api_init`, and `mcp_adapter_init`; creates `openseo-read-v1` with `HttpTransport::class` and `[Permissions::class, 'can_access_mcp_server']`.                                       |
| `includes/class-stored-content.php`          | Bounded UTF-8-safe prefix truncation and plain-text extraction helpers preserving Arabic/RTL multibyte sequences.                                                                                                                           |
| `includes/class-builder-inspector.php`       | Verified Elementor ownership detection (`_elementor_edit_mode`, bounded `_elementor_data` element/widget counting without dumping raw JSON), Gutenberg block inventory preserving custom/unknown blocks, Classic Editor fallback.           |
| `includes/class-link-inspector.php`          | Bounded stored-HTML (`512 KiB`) anchor extraction using PHP `DOMDocument` (with safe fallback tokenizer), Arabic UTF-8 anchor preservation, suspicious-scheme detection, and permission-checked internal target resolution.                 |
| `includes/seo/class-seo-adapter-manager.php` | Plugin detection matrix (`wordpress-seo`, `seo-by-rank-math`, `wp-seopress`, `all-in-one-seo-pack`, `elementor`, `mcp-adapter`), normalized provenance-tagged metadata output, core fallback.                                               |
| `includes/seo/class-yoast-adapter.php`       | Fixed allowlist read-only Yoast SEO metadata adapter.                                                                                                                                                                                       |
| `includes/seo/class-rankmath-adapter.php`    | Fixed allowlist read-only Rank Math metadata adapter.                                                                                                                                                                                       |
| `includes/class-read-abilities.php`          | Registers all 9 versioned (`1.0.0`) read-only abilities with explicit input/output schemas and object-level permission checks.                                                                                                              |
| `uninstall.php`                              | Removes `openseo_seo_reader` role and both OpenSEO capabilities from WordPress roles without deleting site content.                                                                                                                         |
| `CHANGELOG.md`, `readme.txt`, `LICENSE`      | Release metadata, compatibility floor, GPL-2.0-or-later license.                                                                                                                                                                            |
| `tests/run-unit-tests.php`                   | Zero-dependency PHP `8.0+` CLI unit test runner (`68 passed, 0 failed`).                                                                                                                                                                    |

---

## 3. Request Flow

```text
OpenSEO SAM (SamWordPressAdapterService)
  → SamExternalMcpExecutionService (scope, grant, schema, lifecycle, telemetry)
    → Pinned Egress Gateway (docker/sam-mcp-gateway/, IP pin, TLS verify, zero redirect)
      → WordPress MCP Adapter 0.7.4 (/wp-json/openseo-mcp/v1/mcp or /?rest_route=/openseo-mcp/v1/mcp)
        → HttpTransport::check_permission → Permissions::can_access_mcp_server()
          → OpenSEO Ability execute_callback → object-level Permissions::can_read_post/media()
            → Read-only WordPress / SEO / Builder / Link Inspector → JSON result
```

---

## 4. Lifecycle Behavior

- **Activation:** Single-site calls `Permissions::install_role_and_caps()`; network activation iterates existing sites via `Permissions::for_each_network_site()`. Creates or repairs `openseo_seo_reader` to strictly `['read' => true, 'openseo_mcp_read' => true]`.
- **Deactivation:** Preserves role and user assignments so reactivation does not break configured Application Passwords.
- **Uninstall:** Strips `openseo_mcp_read` and `openseo_mcp_read_private` from all roles and removes `openseo_seo_reader`; leaves all posts, pages, media, and SEO metadata untouched.
