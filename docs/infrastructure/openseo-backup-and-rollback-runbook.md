# OpenSEO — Backup and Rollback Runbook (INFRA-01)

- **Date:** 2026-12-29
- **Active Authoritative Stack:** `/home/hatem/projects/SEO-Dashboard` (`compose.openseo.yaml`, project `openseo`)

---

## 1. Retained Backup & Rollback Locations (DO NOT DELETE)

| Location                                                            | Size   | Purpose                                                                                                    |
| ------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------- |
| `/home/hatem/backups/openseo-infra01-pre-consolidation-2026-12-29/` | `2.0G` | Verified INFRA-01 offline snapshot (`quick_check=ok`, `integrity_check=ok`, `fk=0`, `sha256-manifest.txt`) |
| `/home/hatem/openseo-wrangler-state/`                               | `2.0G` | Previous active external SSD Wrangler state + `compose.ssd-override.yaml` + `browser-bridge.env`           |
| `/home/hatem/backups/openseo-d1-recovery-2026-12-27/`               | `7.9G` | Option 3B zero-loss D1 recovery backup + SAM-3B live acceptance telemetry                                  |
| `/home/hatem/backups/openseo-repo-backup-2026-12-28/`               | `204M` | Repository backup snapshot                                                                                 |
| `/media/hatem/Driver E/SEO-Dashboard`                               | ~20G   | Original HDD repository at `30ce79bb798f39691efb3c43cac9f1a91ef1c3a8` (read-only fallback)                 |

---

## 2. Creating a New Offline Backup

```bash
BACKUP_DIR="/home/hatem/backups/openseo-$(date +%Y-%m-%d-%H%M%S)"
cd /home/hatem/projects/SEO-Dashboard
docker compose --env-file .env.docker -f compose.openseo.yaml stop
mkdir -p "$BACKUP_DIR" && chmod 700 "$BACKUP_DIR"
rsync -a /home/hatem/projects/SEO-Dashboard/.wrangler/ "$BACKUP_DIR/"
(cd "$BACKUP_DIR" && find state/v3/d1 -type f | sort | xargs sha256sum) > "$BACKUP_DIR/sha256-manifest.txt"
docker compose --env-file .env.docker -f compose.openseo.yaml start
```

Always keep `*.sqlite`, `*.sqlite-wal`, and `*.sqlite-shm` together. Never discard WAL files manually.

---

## 3. Rollback Scenario A — Revert to External `/home/hatem/openseo-wrangler-state/` (Same SSD Repo)

> **Important:** Do NOT overwrite newer mutations in `.wrangler/` without reconciling first if live writes occurred after cutover.

```bash
cd /home/hatem/projects/SEO-Dashboard
docker compose --env-file .env.docker -f compose.openseo.yaml down
docker compose --env-file .env.docker \
  -p seo-dashboard \
  -f compose.dev.yaml \
  -f compose.browser.yaml \
  -f compose.searxng.yaml \
  -f /home/hatem/openseo-wrangler-state/compose.ssd-override.yaml \
  up -d sam-browser-bridge open-seo-dev sam-searxng
```

## 4. Rollback Scenario B — Revert to Original HDD Repository (`30ce79bb`)

```bash
cd /home/hatem/projects/SEO-Dashboard
docker compose --env-file .env.docker -f compose.openseo.yaml down
cd "/media/hatem/Driver E/SEO-Dashboard"
docker compose --env-file .env.docker \
  -p seo-dashboard \
  -f compose.dev.yaml \
  -f compose.browser.yaml \
  -f compose.searxng.yaml \
  -f /home/hatem/openseo-wrangler-state/compose.ssd-override.yaml \
  up -d sam-browser-bridge open-seo-dev sam-searxng
```

## 5. Forbidden Destructive Commands

Never run:

- `docker system prune -a`
- `docker volume prune`
- `docker compose down -v`
- Deleting `/media/hatem/Driver E/SEO-Dashboard`, `/home/hatem/openseo-wrangler-state/`, or `/home/hatem/backups/*` without separate explicit owner approval.
