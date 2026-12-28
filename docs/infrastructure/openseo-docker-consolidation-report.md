# OpenSEO — Docker Consolidation Report (INFRA-01)

- **Date:** 2026-12-29
- **Canonical Compose File:** `/home/hatem/projects/SEO-Dashboard/compose.openseo.yaml`
- **Canonical Compose Project Name:** `openseo`
- **Application Image:** `open-seo-dev:local` (`923efba4181f`, `3.73GB`)
- **Supporting Images:** `open-seo-sam-browser-bridge:local` (`18d1c23d7d3b`, `3.46GB`), `ghcr.io/searxng/searxng:latest` (`2c7656ab9a5f`, `408MB`)

---

## 1. Unified 3-Container Topology

| Service              | Container Name               | Responsibility                                                                                                                                                                                                                              | Published Ports            | Security / Isolation                                                                                                     |
| -------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `open-seo-dev`       | `openseo-dev-app`            | Unified OpenSEO frontend, backend, SEO tools, SAM agent, project & standalone `/sam` routes, Custom Skills, `human-first-seo-writer`, MCP server & external MCP, Workflows, adaptive execution, automatic continuation, DO/KV/R2/D1 runtime | `127.0.0.1:3101->3101/tcp` | Loopback-only binding; `default`, `sam_browser_ipc`, `sam_search_ipc`                                                    |
| `sam-browser-bridge` | `openseo-sam-browser-bridge` | Independent Chromium/Playwright JS renderer with prewarm (`349ms` post-restart), launch timeout (`20s`), idle shutdown (`600s`), SSRF & redirect protection                                                                                 | None                       | `user: pwuser`, `read_only: true`, `cap_drop: ALL`, `no-new-privileges:true`, `1.5` CPUs, `1536m` RAM, `pids_limit: 256` |
| `sam-searxng`        | `openseo-sam-searxng`        | Independent EN/AR free web search engine with glibc TCP DNS `CurlOpt.RESOLVE` hook                                                                                                                                                          | None                       | `cap_drop: ALL` (+ `CHOWN`, `SETGID`, `SETUID`), `no-new-privileges:true`, `1.0` CPU, `512m` RAM, `pids_limit: 128`      |

## 2. Preserved Modular Compose Files

Existing modular files (`compose.dev.yaml`, `compose.browser.yaml`, `compose.searxng.yaml`) remain untouched for reference and rollback. `compose.openseo.yaml` unifies all three required services under `name: openseo` without `open-seo-scheduler` or any duplicate SAM/app service, and omits any empty `SAM_BROWSER_BRIDGE_TOKEN` override so `.env.browser-bridge` flows cleanly into both `open-seo-dev` and `sam-browser-bridge`.

## 3. Canonical Operational Commands

Run from `/home/hatem/projects/SEO-Dashboard`:

```bash
# Validate rendered config
docker compose --env-file .env.docker -f compose.openseo.yaml config --quiet

# Build (when Dockerfile or bridge code changes)
docker compose --env-file .env.docker -f compose.openseo.yaml build

# Start complete 3-container stack
docker compose --env-file .env.docker -f compose.openseo.yaml up -d

# Check status & health
docker compose --env-file .env.docker -f compose.openseo.yaml ps

# Controlled restart (preserves all persistent state)
docker compose --env-file .env.docker -f compose.openseo.yaml restart

# Stop stack cleanly (NO -v flag!)
docker compose --env-file .env.docker -f compose.openseo.yaml down

# Tail logs
docker compose --env-file .env.docker -f compose.openseo.yaml logs -f open-seo-dev
```

## 4. Cutover & Persistence Verification

- Removed only the 3 stopped `seo-dashboard` containers before starting `openseo` (never touched `openseo-scheduler`, any volumes, any networks, or any of the 21 unrelated containers).
- Initial startup: all 3 containers reported `healthy` after `36s` (after one-time `234s` population of `openseo_open_seo_dev_node_modules`).
- Controlled `docker compose restart`: all 3 containers returned `healthy` after **`22s`**, preserving `/`, `/sam`, both persisted SAM sessions (`human-first-seo-writer@1.0.0`), SearXNG EN (`1,356ms`, `20` results) & AR (`827ms`, `20` results) with `unresponsive: []`, browser bridge prewarm (`ready: true`, `lastLaunchDurationMs: 349`), `85/85` migrations, and D1 `PRAGMA quick_check = ok` (`52.7s`, `0` delta across all 10 tables).
- Mount verification confirmed ZERO references to `/media/hatem/Driver E` or `/home/hatem/openseo-wrangler-state/`.
