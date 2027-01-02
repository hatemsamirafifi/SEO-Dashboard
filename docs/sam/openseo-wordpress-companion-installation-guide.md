# OpenSEO WordPress Companion — Installation & Setup Guide

**Version:** `1.0.0` (Read-Only, `GPL-2.0-or-later`)  
**Requires:** WordPress `6.9+` · PHP `8.0+` · Official WordPress MCP Adapter `0.7.4+` · HTTPS

---

## 1. Build & Verify the Reproducible Package

From the repository root:

```bash
node scripts/build-wp-companion-zip.mjs
sha256sum -c dist/wordpress/openseo-wordpress-companion-1.0.0.zip.sha256
```

Expected artifact (`15` files, zero tests/secrets/dev files):

- `dist/wordpress/openseo-wordpress-companion-1.0.0.zip`
- `dist/wordpress/openseo-wordpress-companion-1.0.0.zip.sha256`
- SHA-256: `a3acf522ce393c2cbb669e86a3c07f867874ee7a13d2995d785ecf1e8a7bff66`

---

## 2. Prerequisites & Dependency Matrix

| Dependency            | Minimum          | Notes                                                                                    |
| --------------------- | ---------------- | ---------------------------------------------------------------------------------------- |
| WordPress             | `6.9`            | Core Abilities API required (`wp_register_ability`).                                     |
| PHP                   | `8.0`            | `DOMDocument` recommended for HTML link extraction (safe fallback included).             |
| WordPress MCP Adapter | `0.7.4`          | Install & activate the official unmodified plugin first.                                 |
| Webmastery Toolkit    | **Not required** | Companion operates independently without Webmastery.                                     |
| Yoast SEO / Rank Math | Optional         | Verified read-only adapters (`28.0` / `1.0.285` tested). AIOSEO/SEOPress detection-only. |
| HTTPS                 | Required         | OpenSEO rejects `http://` endpoints in production/hosted policies.                       |

---

## 3. Installation

1. Upload and activate **WordPress MCP Adapter** (`0.7.4+`).
2. In WordPress Admin → **Plugins → Add New → Upload Plugin**, upload `openseo-wordpress-companion-1.0.0.zip` and activate **OpenSEO WordPress Companion**.
   - On Multisite, network activation provisions `openseo_seo_reader` across existing sites (or activate per site for strict per-site scoping).
3. Verify no dependency warning banner appears.

---

## 4. Configure the Restricted Read-Only Identity

1. Go to **Users → Add New** and create a dedicated user per OpenSEO connection (e.g. `openseo_seo_reader_site`).
2. Assign strictly the **`OpenSEO SEO Reader`** (`openseo_seo_reader`) role.
   - Do **NOT** assign `Editor`, `Author`, `Contributor`, or `Administrator` for routine read access.
   - This role grants strictly `read` + `openseo_mcp_read` (no editorial writes, uploads, publishing, deletion, or settings access).
3. Open the user's profile → **Application Passwords**, create a password named `OpenSEO SAM Read`, and copy it once.
   - **Never** grant `openseo_mcp_read_private` unless you explicitly intend to expose drafts, private posts, and password-protected posts.

---

## 5. Connect in OpenSEO

1. Open **Project Settings → External MCP** (or `/sam` → **Skills & MCP** for standalone owner scope).
2. Select **Connection type:** `WordPress (Companion Plugin)`.
3. Enter the HTTPS site URL (including subdirectory path if applicable, e.g. `https://example.com/blog`).
4. Choose **Permalink mode**:
   - Pretty: `/wp-json/openseo-mcp/v1/mcp`
   - Plain: `/?rest_route=/openseo-mcp/v1/mcp`
5. Enter the `openseo_seo_reader` username and Application Password, then save.
6. When outbound egress is enabled (`pinned_gateway` or hosted `workers_platform_https_only`):
   - Click **Test** and **Refresh catalog** (discovers 9 `openseo-*` tools, all starting `ungranted`).
   - Open **Tools** and explicitly click **Allow read** for the abilities you authorize.
   - Click **Enable**, open **WordPress details**, and click **Verify site identity**.

---

## 6. Upgrade, Revocation & Uninstall

- **Revoke immediately:** Delete the Application Password in WordPress (returns HTTP `401` immediately) and/or click **Revoke stored credentials** / **Disconnect** in OpenSEO.
- **Upgrade:** Upload the newer plugin ZIP and verify `companion_version` / `contract_version` via **Verify site identity**.
- **Deactivate:** Preserves role assignments cleanly for reactivation.
- **Uninstall:** Removes `openseo_seo_reader` and strips `openseo_mcp_read` / `openseo_mcp_read_private` from all roles. Site content, media, and SEO metadata are never deleted.

> **Do NOT** publish this artifact to WordPress.org or install it on production sites without separate deployment approval.
