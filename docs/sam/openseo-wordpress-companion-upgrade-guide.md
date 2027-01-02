# OpenSEO WordPress Companion Upgrade Guide (`1.0.0` → `1.1.0`)

**Artifact:** `dist/wordpress/openseo-wordpress-companion-1.1.0.zip`
**SHA-256:** `11788a30a75f9f19813e1d639863b85c284cd9e78922e2ecb661497e3b18d61f`
**License:** `GPL-2.0-or-later`
**Compatibility floor:** WordPress `6.9+`, PHP `8.0+`, unmodified `mcp-adapter 0.7.4+`

## 1. What Changes in `1.1.0`

- Keeps `openseo-read-v1` (`/wp-json/openseo-mcp/v1/mcp`) strictly read-only with the same **9** read abilities from `1.0.0`.
- Adds a separate `openseo-write-v1` server (`/wp-json/openseo-mcp/v1/write` and `/?rest_route=/openseo-mcp/v1/write`) exposing **17** tools (`9` read + `8` draft-write, concurrency, and receipt abilities).
- Adds the least-privilege `openseo_draft_writer` role without adding write capabilities to `openseo_seo_reader`.
- Creates the durable receipt table `{$wpdb->prefix}openseo_mcp_receipts` with a unique `(blog_id, idempotency_key)` constraint.
- Adds additive `current_user_scopes` booleans (`create_draft`, `edit_draft`, `edit_draft_seo`) on `openseo/get-site-identity`.
- Leaves publishing, scheduling, deletion, Elementor layout mutation, and published-object editing **disabled**.

## 2. Pre-Upgrade Checklist

1. Verify the ZIP checksum before uploading:
   ```bash
   sha256sum openseo-wordpress-companion-1.1.0.zip
   # Expect: 11788a30a75f9f19813e1d639863b85c284cd9e78922e2ecb661497e3b18d61f
   ```
2. Back up the WordPress database and existing `wp-content/plugins/openseo-wordpress-companion/` directory.
3. Confirm WordPress `6.9+`, PHP `8.0+`, and unmodified `mcp-adapter 0.7.4+` are active.
4. Confirm you do **not** intend to enable writes on production sites during Phase 3 (all OpenSEO-side write controls remain disabled by default: `SAM_EXTERNAL_MCP_ENABLED=false`).

## 3. Upgrade Steps (Disposable / Staging Environment)

1. Extract `openseo-wordpress-companion-1.1.0.zip` cleanly over `wp-content/plugins/openseo-wordpress-companion/` and restore web-server ownership (e.g., `www-data:www-data`).
2. Run the plugin upgrade routine (or deactivate + reactivate the plugin in WP Admin / WP-CLI):
   ```bash
   wp eval '
     \OpenSEO\WordPressCompanion\Permissions::install_role_and_caps();
     \OpenSEO\WordPressCompanion\Receipt_Store::install_table();
   '
   ```
3. Verify the upgrade state:
   - `OPENSEO_WP_COMPANION_VERSION === '1.1.0'`.
   - `{$wpdb->prefix}openseo_mcp_receipts` exists.
   - `openseo_seo_reader` retains strictly `["read","openseo_mcp_read"]`.
   - `openseo_draft_writer` has strictly `["read","openseo_mcp_read","openseo_mcp_create_draft","openseo_mcp_edit_draft","openseo_mcp_edit_draft_seo"]`.
4. (Optional, test/staging only) Create a **separate** WordPress user with role `openseo_draft_writer` and generate a dedicated Application Password. Do **not** upgrade an existing `openseo_seo_reader` user to `openseo_draft_writer`.

## 4. OpenSEO Connection Setup

- Existing read connections (`/openseo-mcp/v1/mcp`) continue working unchanged.
- To test Phase 3 draft workflows in an isolated environment, add a separate connection in **Project Settings → External MCP** selecting:
  - Connection type: **WordPress**
  - WordPress server channel: **Approval-controlled draft writes (`/openseo-mcp/v1/write`)**
  - Dedicated `openseo_draft_writer` username and Application Password
- Connections start **disabled** in `analysis_only` mode with all tools **ungranted**. Explicitly refresh the catalog, grant only required read helpers and `allow_write_with_approval` draft abilities, enable the connection, verify site identity, and switch execution mode to `Approval Mode (draft-only writes)`.

## 5. Rollback Procedure

1. Disable or disconnect the `/write` connection in OpenSEO and revoke the `openseo_draft_writer` Application Password in WordPress.
2. Restore the backed-up `1.0.0` plugin directory (`openseo-wordpress-companion-1.0.0.zip`, SHA-256 `a3acf522ce393c2cbb669e86a3c07f867874ee7a13d2995d785ecf1e8a7bff66`).
3. Remove the `openseo_draft_writer` role if unused. The `{$wpdb->prefix}openseo_mcp_receipts` table is ignored by `1.0.0` and is retained for audit safety unless the plugin is uninstalled (`uninstall.php` drops the receipt table and removes both OpenSEO roles and capabilities across existing sites).
