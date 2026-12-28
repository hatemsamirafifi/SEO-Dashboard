# OpenSEO — Infrastructure Inventory (INFRA-01)

- **Date:** 2026-12-29
- **Authoritative Repository:** `/home/hatem/projects/SEO-Dashboard` (`/dev/sdb4` `ext4`, `35G` free)
- **Canonical Compose Project:** `openseo` (`compose.openseo.yaml`)
- **Active Images:** `open-seo-dev:local` (`923efba4181f`, `3.73GB`), `open-seo-sam-browser-bridge:local` (`18d1c23d7d3b`, `3.46GB`), `ghcr.io/searxng/searxng:latest` (`2c7656ab9a5f`, `408MB`)

---

## 1. Before-and-After Architecture

- **Before INFRA-01:** OpenSEO + SAM ran inside one application container (`openseo-dev-app`), alongside independent `openseo-sam-searxng` and `openseo-sam-browser-bridge`, managed under Compose project `seo-dashboard` using 4 separate Compose files (`compose.dev.yaml`, `compose.browser.yaml`, `compose.searxng.yaml`, and external `/home/hatem/openseo-wrangler-state/compose.ssd-override.yaml`). Persistent Wrangler state resided outside the repository at `/home/hatem/openseo-wrangler-state/`.
- **After INFRA-01:** Same unified 3-container architecture (`openseo-dev-app`, `openseo-sam-searxng`, `openseo-sam-browser-bridge`) — **no** split frontend/backend/SAM/Skills/MCP/Workflow containers — now consolidated under one canonical Compose file (`compose.openseo.yaml`, project `openseo`) with persistent state inside `/home/hatem/projects/SEO-Dashboard/.wrangler/` and bridge credentials in gitignored `.env.browser-bridge` (`chmod 600`).

---

## 2. Docker Resource Classification

### Containers

| Name                                                                                                                                                                                                      | Image                                   | Status                 | Compose Project                    | Classification     | Notes                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------- | ---------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `openseo-dev-app`                                                                                                                                                                                         | `open-seo-dev:local`                    | `Up (healthy)`         | `openseo`                          | `REQUIRED_CORE`    | Unified OpenSEO + SAM + Skills + MCP + Workflows + Wrangler/workerd (`127.0.0.1:3101->3101/tcp`)                 |
| `openseo-sam-searxng`                                                                                                                                                                                     | `ghcr.io/searxng/searxng:latest`        | `Up (healthy)`         | `openseo`                          | `REQUIRED_SUPPORT` | Independent EN/AR free web search engine (no published host ports)                                               |
| `openseo-sam-browser-bridge`                                                                                                                                                                              | `open-seo-sam-browser-bridge:local`     | `Up (healthy)`         | `openseo`                          | `REQUIRED_SUPPORT` | Independent hardened Chromium/Playwright renderer (no published host ports, non-root `pwuser`, read-only rootfs) |
| `openseo-scheduler`                                                                                                                                                                                       | `sha256:92798e323b38`                   | `Exited (0)` (3 weeks) | `seo-dashboard`                    | `HISTORICAL`       | References old HDD script mount; awaiting cleanup approval                                                       |
| `n8n-hatem`, `sandbox-runner-1`, `sandbox-api`, `searxng`, `n8n-db-prep`, `sandbox-certs`                                                                                                                 | n8n / searxng / alpine                  | Up / Exited            | `n8n`                              | `UNRELATED`        | Untouched (`n8n`'s `searxng` on `127.0.0.1:8888`)                                                                |
| `bookly-loopback-loopback-1`, `bookly-scheduler`, `bookly-queue`, `bookly-backend`, `bookly-nginx`, `bookly-frontend`, `bookly-php-dependencies`, `bookly-postgres`, `bookly-redis`, `bookly-meilisearch` | bookly / postgres / redis / meilisearch | Up / Exited            | `bookly-loopback` / `bookly-linux` | `UNRELATED`        | Untouched                                                                                                        |
| `portainer`                                                                                                                                                                                               | `portainer/portainer-ce:latest`         | Up                     | —                                  | `UNRELATED`        | Untouched                                                                                                        |
| `mse-gemini-server`, `gemini-proxy`, `msemax-api`, `mse_ai_api`                                                                                                                                           | mse / gemini                            | Exited                 | `mse_*` / `gemini-proxy`           | `UNRELATED`        | Untouched                                                                                                        |

### Volumes

| Volume                                                             | Size   | Classification     | Notes                                                                               |
| ------------------------------------------------------------------ | ------ | ------------------ | ----------------------------------------------------------------------------------- |
| `openseo_open_seo_dev_node_modules`                                | active | `REQUIRED_CORE`    | Linux `node_modules` for `openseo-dev-app`                                          |
| `openseo_open_seo_dev_pnpm_store`                                  | active | `REQUIRED_SUPPORT` | pnpm store cache for `openseo-dev-app`                                              |
| Anonymous `d7f723034b8b...` (`/etc/searxng`)                       | ~4K    | `REQUIRED_SUPPORT` | Active volume created for `openseo-sam-searxng`                                     |
| `seo-dashboard_open_seo_dev_node_modules`                          | `1.7G` | `DUPLICATE`        | Superseded by `openseo_open_seo_dev_node_modules`; awaiting cleanup approval        |
| `seo-dashboard_open_seo_dev_pnpm_store`                            | `1.5G` | `DUPLICATE`        | Superseded by `openseo_open_seo_dev_pnpm_store`; awaiting cleanup approval          |
| `seo-dashboard_open_seo_data`                                      | `2.6M` | `HISTORICAL`       | Old Nov 20 self-host volume (`deploy/`, `state/`); awaiting review/cleanup approval |
| Anonymous `440268d14e64...`                                        | `4.0K` | `HISTORICAL`       | Old anonymous `/etc/searxng` volume; awaiting cleanup approval                      |
| All `bookly-*`, `n8n_*`, `portainer_data`, other anonymous volumes | —      | `UNRELATED`        | Untouched                                                                           |

### Networks

| Network                                                    | ID             | Classification     | Notes                                            |
| ---------------------------------------------------------- | -------------- | ------------------ | ------------------------------------------------ |
| `openseo_default`                                          | `4709c4bd9a21` | `REQUIRED_CORE`    | Active bridge for `openseo-dev-app`              |
| `openseo_sam_browser_ipc`                                  | `356b8633fbd8` | `REQUIRED_SUPPORT` | Internal-only IPC between app and browser bridge |
| `openseo_sam_browser_egress`                               | `47b7a110ab0b` | `REQUIRED_SUPPORT` | Public egress bridge for Chromium                |
| `openseo_sam_search_ipc`                                   | `7caca2df5045` | `REQUIRED_SUPPORT` | Internal-only IPC between app and SearXNG        |
| `openseo_sam_search_egress`                                | `e57b23fcc733` | `REQUIRED_SUPPORT` | Public egress bridge for SearXNG                 |
| `seo-dashboard_default`                                    | `a0bd20babf0d` | `HISTORICAL`       | Old Compose network; awaiting cleanup approval   |
| `seo-dashboard_sam_browser_egress`                         | `9937bf5380fe` | `HISTORICAL`       | Old Compose network; awaiting cleanup approval   |
| `seo-dashboard_sam_browser_ipc`                            | `cf43c1d7c12b` | `HISTORICAL`       | Old Compose network; awaiting cleanup approval   |
| `seo-dashboard_sam_search_egress`                          | `ce11100e49d1` | `HISTORICAL`       | Old Compose network; awaiting cleanup approval   |
| `seo-dashboard_sam_search_ipc`                             | `08850ea3653a` | `HISTORICAL`       | Old Compose network; awaiting cleanup approval   |
| All `bookly-*`, `n8n_*`, `mse_*`, `bridge`, `host`, `none` | —              | `UNRELATED`        | Untouched                                        |

---

## 3. Authoritative Host Paths & Disk Usage

| Path                                                                | Size                              | Role                                                                                                                                   |
| ------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `/home/hatem/projects/SEO-Dashboard`                                | ~3.5G (excl. `.wrangler`)         | Single authoritative repository (SSD `/dev/sdb4`)                                                                                      |
| `/home/hatem/projects/SEO-Dashboard/.wrangler`                      | `2.0G`                            | Consolidated active Wrangler state (D1/DO/KV/R2/Workflows)                                                                             |
| `/home/hatem/projects/SEO-Dashboard/.env.browser-bridge`            | `74B` (`chmod 600`)               | Gitignored browser bridge bearer token env file                                                                                        |
| `/home/hatem/openseo-wrangler-state/`                               | `2.0G`                            | Superseded external SSD state (retained intact for rollback)                                                                           |
| `/home/hatem/backups/openseo-infra01-pre-consolidation-2026-12-29/` | `2.0G`                            | Verified INFRA-01 pre-cutover offline backup                                                                                           |
| `/home/hatem/backups/openseo-d1-recovery-2026-12-27/`               | `7.9G`                            | Prior D1 recovery backup & SAM-3B live telemetry archive                                                                               |
| `/home/hatem/backups/openseo-repo-backup-2026-12-28/`               | `204M`                            | Prior repository backup                                                                                                                |
| `/media/hatem/Driver E/SEO-Dashboard`                               | ~20G incl. excluded bulk dirs     | Original HDD repo at `30ce79bb` (retained intact for rollback)                                                                         |
| `/dev/sdb4` free space                                              | `35G` free (`84%` used of `220G`) | Before INFRA-01: `42G` free (`81%`); delta = `2.0G` offline backup + `2.0G` consolidated `.wrangler` + `~3.2G` new `openseo_*` volumes |
