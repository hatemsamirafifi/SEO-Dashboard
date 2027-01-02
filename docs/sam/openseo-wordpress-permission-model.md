# OpenSEO WordPress Companion — Read-Only Permission Model

**Date:** 2027-01-02  
**Implementation:** `wordpress/openseo-wordpress-companion/includes/class-permissions.php`  
**Resolves:** Phase 0 Webmastery `v3.2.2` permission mismatch (which required `edit_posts`/`edit_pages`/`edit_post` for editorial and SEO reads).

---

## 1. Role & Capability Design

| Role / Capability               | Default Grant                        | Purpose                                                                                                                                   |
| ------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Role: `openseo_seo_reader`      | Created on activation                | Dedicated per-site read-only identity for SAM Application Passwords. Holds **strictly** `read` + `openseo_mcp_read`.                      |
| Cap: `openseo_mcp_read`         | Granted ONLY to `openseo_seo_reader` | Grants access to `openseo-read-v1` transport and published, non-password-protected eligible public content.                               |
| Cap: `openseo_mcp_read_private` | **NOT granted by default**           | Optional explicit administrator opt-in to allow reading `private`, `draft`, `pending`, `future`, or password-protected posts/attachments. |

### Explicitly Absent Editorial / Admin Capabilities

`openseo_seo_reader` holds **NONE** of: `edit_posts`, `edit_pages`, `edit_others_posts`, `publish_posts`, `delete_posts`, `upload_files`, `manage_categories`, `manage_options`, `activate_plugins`, `install_plugins`, or `edit_themes`. Even if an existing site modified `openseo_seo_reader`, activation strips any extra capabilities back to strictly `['read', 'openseo_mcp_read']`.

---

## 2. Authorization Layers (Defense in Depth)

1. **Application Password Inheritance:** WordPress binds every Application Password strictly to its user's role and capabilities. Revoking the password immediately produces HTTP `401` (verified live on Site A).
2. **Transport Gate (`Permissions::can_access_mcp_server`):**
   - Rejects unauthenticated callers (`401`).
   - On multisite, rejects non-members of the current blog (`403`) even if they hold both OpenSEO caps globally.
   - Checks `openseo_mcp_read` explicitly (on multisite, even network super admins must hold an explicit grant in `$user->allcaps`).
3. **Eligible Post-Type Allowlist (`Permissions::is_eligible_post_type`):**
   - Requires `get_post_type_object($type)->public === true`.
   - Explicitly excludes `attachment`, `revision`, `nav_menu_item`, `wp_block`, `wp_template`, `wp_template_part`, `wp_global_styles`, `wp_navigation`, `wp_font_family`, `wp_font_face`, `elementor_library`, `custom_css`, `customize_changeset`, `oembed_cache`, and `user_request`.
4. **Object-Level Visibility (`Permissions::can_read_post` / `can_read_media`):**
   - Default (`openseo_seo_reader`): `post_status === 'publish'` AND `post_password === ''`.
   - Draft, private, pending, future, trash, auto-draft, and password-protected posts return `403 openseo_forbidden`.
   - Attachments inherit parent post visibility checks (`post_parent > 0` calls `can_read_post($parent)`).
   - `Link_Inspector` checks `Permissions::can_read_post()` before disclosing `target_post_id` (returning `outside_read_scope` with `null` ID for non-readable targets).
   - `get-media` filters `used_as_featured_on[]` strictly to readable post IDs.
5. **OpenSEO-Side Enforcement (Independent Layer):**
   - `samExternalMcpReadPolicy.ts` restricts `kind === "wordpress"` Companion connections strictly to the 9 canonical `OPENSEO_WP_READ_ABILITIES` slugs/tool names.
   - Unknown/newly discovered tools remain denied by default (`0` auto-grants).
   - `SamExternalMcpExecutionService` enforces scope, active grant matching schema fingerprint, `analysis_only` mode, and pinned egress gateway.

---

## 3. Live Verification Summary (WordPress `6.9.4`)

- `READER_CAPS_A = ["read", "openseo_mcp_read"]`
- `READER_CAPS_B = ["read", "openseo_mcp_read"]`
- `POST /wp-json/wp/v2/posts` using `openseo_reader_a`: **HTTP `403`**.
- `openseo/list-content` excludes `draft` (`13`), `private` (`14`), and password-protected (`15`) posts.
- `openseo/list-content` with `status: ["draft"]`: **`isError: true`**.
- `openseo/get-content` on IDs `13`, `14`, `15`: **`isError: true`** for all three.
- Subscriber (`sam_denied_a`) accessing `openseo-mcp/v1/mcp`: **denied**.
- Revoked Application Password on Site A: **HTTP `401`**.
- PHP multisite/super-admin unit tests: **passed** (`68/68` inside `wordpress:cli-php8.3`).
