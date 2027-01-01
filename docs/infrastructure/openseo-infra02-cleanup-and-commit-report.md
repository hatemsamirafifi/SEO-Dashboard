# OpenSEO — INFRA-02 Cleanup & Commit Report

- **Date:** 2026-12-29
- **Authoritative Repository:** `/home/hatem/projects/SEO-Dashboard`
- **Branch:** `feat/keyword-intelligence-and-providers`
- **Canonical Compose Project:** `openseo` (`compose.openseo.yaml`)
- **Resolved SearXNG Digest (preserved, no upgrade):** `ghcr.io/searxng/searxng@sha256:2c7656ab9a5f6d50783c9345174d126c070de859ac784045b603b90db7effcd0`
- **Note:** Left uncommitted intentionally so the CI-verified remote candidate SHA (`3bf981810b0d43f6d881eda05a31ebcaeae55839`) remains exact.

---

## 1. Targeted Docker Cleanup Executed (9 Explicit Resources)

No wildcards, force flags, or global prune commands were used. Every resource was verified to have zero active/required dependencies before removal.

| Resource                                                           | Type                                                       | Recorded Size | Pre-Check Users   | Status      |
| ------------------------------------------------------------------ | ---------------------------------------------------------- | ------------: | ----------------- | ----------- |
| `openseo-scheduler`                                                | Exited container (`seo-dashboard`, mounted old HDD script) |    negligible | Exited 3 weeks    | **Removed** |
| `seo-dashboard_open_seo_dev_node_modules`                          | Named volume                                               |        `1.7G` | `''` (0 users)    | **Removed** |
| `seo-dashboard_open_seo_dev_pnpm_store`                            | Named volume                                               |        `1.5G` | `''` (0 users)    | **Removed** |
| `440268d14e64283d11c86a9ac6874d71de737366a570e68d01d2a2a75df8cf4e` | Anonymous volume (old SearXNG `/etc/searxng`)              |        `4.0K` | `''` (0 users)    | **Removed** |
| `seo-dashboard_default`                                            | Docker network                                             |    negligible | `''` (0 attached) | **Removed** |
| `seo-dashboard_sam_browser_egress`                                 | Docker network                                             |    negligible | `''` (0 attached) | **Removed** |
| `seo-dashboard_sam_browser_ipc`                                    | Docker network                                             |    negligible | `''` (0 attached) | **Removed** |
| `seo-dashboard_sam_search_egress`                                  | Docker network                                             |    negligible | `''` (0 attached) | **Removed** |
| `seo-dashboard_sam_search_ipc`                                     | Docker network                                             |    negligible | `''` (0 attached) | **Removed** |

### Disk Space Before vs After Cleanup

| Metric                                    |                          Before Cleanup |                               After Cleanup |                    Reclaimed |
| ----------------------------------------- | --------------------------------------: | ------------------------------------------: | ---------------------------: |
| `/dev/sdb4` available (`df -h`)           |                      `35G` (`84%` used) |                      **`41G` (`81%` used)** |                 **`+6 GiB`** |
| Docker Local Volumes (`docker system df`) | `57` (`12.33GB`, `8.076GB` reclaimable) | **`54` (`9.432GB`, `5.173GB` reclaimable)** | **`-2.90 GB`** (`3` volumes) |

### Explicitly Retained Resources (Untouched)

- `seo-dashboard_open_seo_data` (`2.6M`, inspected only: contains Nov 20 `deploy/config.json` and `state/v3/` — **NOT removed**)
- `/home/hatem/openseo-wrangler-state/` (`2.0G`)
- `/home/hatem/backups/openseo-infra01-pre-consolidation-2026-12-29/` (`2.0G`)
- `/home/hatem/backups/openseo-d1-recovery-2026-12-27/` (`7.9G`)
- `/home/hatem/backups/openseo-repo-backup-2026-12-28/` (`204M`)
- `/media/hatem/Driver E/SEO-Dashboard` (`30ce79bb798f39691efb3c43cac9f1a91ef1c3a8`)
- All `3` active `openseo` containers (`openseo-dev-app`, `openseo-sam-searxng`, `openseo-sam-browser-bridge`)
- All `22` non-OpenSEO running/exited containers (Bookly, n8n, `n8n`'s `searxng`, Portainer, MSE/Gemini)
- All `45` unrelated concurrent dirty files in `/home/hatem/projects/SEO-Dashboard`

---

## 2. Final Local Infrastructure & CI-Fix Commits

| Commit                        | SHA                                        | Tree SHA                                   | Committed Files                                                                                                                                                                            |
| ----------------------------- | ------------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **SAM-3C Baseline**           | `199e5178279eb33a25402fefa9cb313212ad699f` | `05522f33bbacec0de45d876bdec46be30e28df8a` | Prior closure baseline                                                                                                                                                                     |
| **Commit A (`test(sam)`)**    | `673149fcc2f0701c47c4f9ef6100c0d81780b7f3` | `04e08627fd5945b41e0f0988b819c7f911cb6603` | `src/server/features/sam/samCapabilitiesAndResearch.test.ts` (synthetic `BETTER_AUTH_SECRET` fallback in `beforeEach`/`afterEach` so external MCP AES-GCM tests pass in CI without `.env`) |
| **Commit B (`chore(infra)`)** | `3bf981810b0d43f6d881eda05a31ebcaeae55839` | `6fc9fe00e49427412eb9e11b0d8249705343fbb5` | `compose.openseo.yaml` + 6 files under `docs/infrastructure/openseo-*.md` (portable relative links, portable repo-root header, resolved SearXNG digest documented)                         |

Excluded strictly from Git: `.wrangler/`, `.env*` credentials, `.env.browser-bridge`, `.dev.vars`, browser bridge tokens, SQLite/WAL files, backups, runtime sessions, `core` crash dump, and all `45` unrelated concurrent dirty files.

---

## 3. Post-Cleanup Live Runtime Verification

- Active `openseo` containers: exact `3` (`openseo-dev-app`, `openseo-sam-searxng`, `openseo-sam-browser-bridge`), all `healthy`, `Project=openseo`.
- OpenSEO `/` (`HTTP 200`), standalone `/sam` (`HTTP 200`).
- Persisted SAM sessions intact: `standalone_8291ffd3-...` (`cancelled`, `seg=5`, `human-first-seo-writer@1.0.0`, `6` msgs) and `standalone_655ae953-...` (`completed`, `seg=0`, `2` msgs).
- Chromium bridge `/health`: `healthy` (idle auto-shutdown verified cleanly after 42m idle: `ready: false`, `browserRunning: false`, `lastLaunchDurationMs: 349`).
- SearXNG EN: `200`, `1,311ms`, `20` results, `unresponsive: []`.
- SearXNG AR: `200`, `1,363ms`, `20` results, `unresponsive: []`.
- Migrations: `85/85` applied (latest `0084_kgr_brightdata.sql`).
- D1 `PRAGMA quick_check` (`mmap_size=0`, read-only): **`ok`** (`52.0s`).
- All 10 provider/GSC/project/keyword table counts: **`0` delta** (`kgr_brightdata` `2/3`, `mangools` `11/15`, `serper` `29/28`, `gsc_connections` `8`, `projects` `11`, `saved_keywords` `219`, `gsc_search_performance` `1,056,838`).
- Frozen Market-Level KD: **`249/249 OK`** on SSD (`0` real content diffs in archive after LF/CRLF normalization); Engine C remains `inactive_blocked`.
