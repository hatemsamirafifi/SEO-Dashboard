# Disposable WordPress MCP Phase 0 Test Harness

Development-only, completely isolated WordPress integration environment for SAM Phase 0 validation.

- **Compose project:** `openseo-wp-mcp-phase0`
- **Site A:** `http://127.0.0.1:18081` (WordPress `6.9.4-php8.3-apache`, `mcp-adapter v0.7.4`, `webmastery-site-toolkit-for-mcp v3.2.2`, Yoast SEO `28.0`, Elementor `4.4.6`, EN/AR Gutenberg + Classic + Page + `seo_guide` CPT + Elementor page + Media)
- **Site B:** `http://127.0.0.1:18082` (WordPress `6.9.4-php8.3-apache`, `mcp-adapter v0.7.4`, `webmastery-site-toolkit-for-mcp v3.2.2`, Rank Math `1.0.285`, overlapping numeric post IDs, EN/AR Gutenberg + Classic + Page + Media)
- **Database:** `mariadb:11.4` (`wp_site_a`, `wp_site_b`) on dedicated volume `openseo-wp-mcp-phase0-db-data`
- **Network:** dedicated bridge `openseo-wp-mcp-phase0-net` (no connection to `openseo_*` networks)
- **Auth:** `WP_ENVIRONMENT_TYPE=local` enables WordPress Application Passwords over loopback HTTP strictly inside this disposable harness. Do not copy this setting to production.

## Usage

```bash
# Start harness
docker compose -f tests/fixtures/wordpress-mcp/compose.wp-mcp-phase0.yaml up -d

# Provision sites, plugins (with SHA-256 verification), fixtures, and local credentials
bash tests/fixtures/wordpress-mcp/setup-harness.sh

# Stop harness (preserves volumes; leaves OpenSEO containers untouched)
docker compose -f tests/fixtures/wordpress-mcp/compose.wp-mcp-phase0.yaml stop
```

Generated Application Passwords are written solely to `tests/fixtures/wordpress-mcp/artifacts/runtime-credentials.json` (`chmod 600`, gitignored). Plugin ZIPs are also gitignored.
