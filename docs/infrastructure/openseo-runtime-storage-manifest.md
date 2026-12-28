# OpenSEO — Runtime Storage Manifest (INFRA-01)

- **Date:** 2026-12-29
- **Authoritative State Root:** `/home/hatem/projects/SEO-Dashboard/.wrangler/` (container mount: `/app/.wrangler`)
- **Total Size:** `2.0G` on `/dev/sdb4` (`ext4`)
- **Git Protection:** `.wrangler`, `.env.browser-bridge`, `.dev.vars`, `.env`, `.env.docker` all verified ignored via `git check-ignore -v`

---

## 1. Wrangler `state/v3/` Directory Breakdown

| Subdirectory              | Size   | File Count | Contents                                                                                                                                                                    |
| ------------------------- | ------ | ---------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state/v3/d1/`            | `1.9G` |        `7` | Primary D1 SQLite DB (`8776b4b8f1ef4325faa1c4edcc1d76726313abcd813c380a6b567bfe699b1f34.sqlite`, `2,018,078,720` bytes) + WAL/SHM, `metadata.sqlite` + WAL/SHM, `d1.sqlite` |
| `state/v3/do/`            | `65M`  |      `167` | Durable Objects (SAM chat agents, task checkpoints, alarms, trace state, credit limiters)                                                                                   |
| `state/v3/r2/`            | `34M`  |      `443` | Local R2 object storage                                                                                                                                                     |
| `state/v3/workflows/`     | `11M`  |      `150` | Cloudflare Workflows local persistence                                                                                                                                      |
| `state/v3/observability/` | `1.3M` |        `4` | Local observability traces                                                                                                                                                  |
| `state/v3/kv/`            | `176K` |       `12` | KV storage (custom Skills & versions, standalone sessions, external MCP configs)                                                                                            |
| `state/v3/cache/`         | `48K`  |        `3` | Local runtime cache                                                                                                                                                         |

## 2. Offline Pre-Consolidation SHA-256 Manifest (`d1/`)

Recorded in `/home/hatem/backups/openseo-infra01-pre-consolidation-2026-12-29/sha256-manifest.txt` and verified `7/7 OK` after copying into `/home/hatem/projects/SEO-Dashboard/.wrangler/`:

| SHA-256                                                            | File                                                                                                                 |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `71530cfc77f7b9bc5c237847697702aef33b5e23d70206fe336effa35c0e1c8c` | `state/v3/d1/miniflare-D1DatabaseObject/8776b4b8f1ef4325faa1c4edcc1d76726313abcd813c380a6b567bfe699b1f34.sqlite`     |
| `519040db73ab9ec6d139723036cae9b2d5becd76e0334d5fe67f74d8bb74dd0e` | `state/v3/d1/miniflare-D1DatabaseObject/8776b4b8f1ef4325faa1c4edcc1d76726313abcd813c380a6b567bfe699b1f34.sqlite-shm` |
| `b7209d2aad7cd492bdfa0e0a207822a8f4c4018322cb5dbb1a77199a21c0abfc` | `state/v3/d1/miniflare-D1DatabaseObject/8776b4b8f1ef4325faa1c4edcc1d76726313abcd813c380a6b567bfe699b1f34.sqlite-wal` |
| `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` | `state/v3/d1/miniflare-D1DatabaseObject/d1.sqlite`                                                                   |
| `95a1a46d2b18b73307ebfd9a38ff0804289b561f23063d179771ee7d8f366563` | `state/v3/d1/miniflare-D1DatabaseObject/metadata.sqlite`                                                             |
| `fd4c9fda9cd3f9ae7c962b0ddf372294d55580e1aa165aa06129b8549389eb`   | `state/v3/d1/miniflare-D1DatabaseObject/metadata.sqlite-shm`                                                         |
| `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` | `state/v3/d1/miniflare-D1DatabaseObject/metadata.sqlite-wal`                                                         |

## 3. Verified D1 Schema & Table Reconciliation

- `PRAGMA quick_check` (offline backup): **`ok`** (`60.6s`)
- `PRAGMA integrity_check` (offline backup): **`ok`** (`58.0s`)
- `PRAGMA foreign_key_check` (offline backup): **`0` violations** (`0.5s`)
- `PRAGMA quick_check` (consolidated DB, pre-start): **`ok`** (`21.7s`)
- `PRAGMA quick_check` (consolidated DB, post-restart): **`ok`** (`52.7s`)
- Schema: `116` tables, `340` indexes, `90` rows in `d1_migrations` (`local-d1-migration-guard.mjs --check`: `85/85` Drizzle migration files applied, latest `0084_kgr_brightdata.sql`; optional `0085` NOT created)

| Table                               | Pre-Consolidation | Post-Restart |   Delta |
| ----------------------------------- | ----------------: | -----------: | ------: |
| `kgr_brightdata_quota_reservations` |               `2` |          `2` | **`0`** |
| `kgr_brightdata_usage_events`       |               `3` |          `3` | **`0`** |
| `mangools_quota_reservations`       |              `11` |         `11` | **`0`** |
| `mangools_usage_events`             |              `15` |         `15` | **`0`** |
| `serper_quota_reservations`         |              `29` |         `29` | **`0`** |
| `serper_usage_events`               |              `28` |         `28` | **`0`** |
| `gsc_connections`                   |               `8` |          `8` | **`0`** |
| `projects`                          |              `11` |         `11` | **`0`** |
| `saved_keywords`                    |             `219` |        `219` | **`0`** |
| `gsc_search_performance`            |       `1,056,838` |  `1,056,838` | **`0`** |

## 4. Secret Environment Files (Names & Modes Only)

- `/home/hatem/projects/SEO-Dashboard/.env` (`0600`)
- `/home/hatem/projects/SEO-Dashboard/.env.docker` (`0600`)
- `/home/hatem/projects/SEO-Dashboard/.env.local` (`0600`)
- `/home/hatem/projects/SEO-Dashboard/.env.openpagerank` (`0600`)
- `/home/hatem/projects/SEO-Dashboard/.env.browser-bridge` (`0600`, copied from `/home/hatem/openseo-wrangler-state/browser-bridge.env`)
- `/home/hatem/projects/SEO-Dashboard/.dev.vars` (`0600`)
