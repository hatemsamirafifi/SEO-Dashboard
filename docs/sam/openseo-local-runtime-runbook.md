# OpenSEO Local Docker Runtime Runbook (Phase 3.2)

This runbook documents the durable, reproducible local development startup and restart procedure reusing the existing `openseo` Docker Compose project with zero duplicate containers or volumes.

---

## 1. Architecture & Preserved Infrastructure

| Component                    | Source / Volume                                                        | Container Target                   | Purpose                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------- |
| Base Compose config          | `/home/hatem/projects/SEO-Dashboard/compose.openseo.yaml`              | `openseo` project                  | Primary stack (`open-seo-dev`, `sam-browser-bridge`, `sam-searxng`)                          |
| Phase 3.2 override           | `/home/hatem/.local/state/openseo/compose.phase3.2.override.yaml`      | `open-seo-dev`                     | Selects Phase 3.2 worktree, publishes `3002` + `3101`, pins `SAM_EXTERNAL_MCP_ENABLED=false` |
| Active code worktree         | `/home/hatem/projects/SEO-Dashboard-phase3.2-worktree`                 | `/app`                             | Verified `feat/sam-mcp-phase-3.2` runtime (`b7ed6591` + docs)                                |
| Persistent Wrangler/D1 state | `/home/hatem/projects/SEO-Dashboard/.wrangler`                         | `/app/.wrangler`                   | Preserves local D1 (`88/88` migrations, 11 projects, 88 SAM sessions, 9,928 rank snapshots)  |
| Local secrets & bindings     | `/home/hatem/projects/SEO-Dashboard/.dev.vars`                         | `/app/.dev.vars:ro`                | Preserves Workerd env vars (never printed or duplicated)                                     |
| Docker env file              | `/home/hatem/projects/SEO-Dashboard/.env.docker`                       | `env_file`                         | Preserves API keys, auth mode, port `3101`, pilot config                                     |
| Browser bridge env           | `/home/hatem/projects/SEO-Dashboard/.env.browser-bridge`               | `env_file`                         | Preserves `SAM_BROWSER_BRIDGE_TOKEN`                                                         |
| Named volumes                | `openseo_open_seo_dev_node_modules`, `openseo_open_seo_dev_pnpm_store` | `/app/node_modules`, `/pnpm/store` | Reused Linux deps & pnpm cache                                                               |

Previous override (`/home/hatem/.local/state/openseo/compose.phase3.1.override.yaml`) is preserved unmodified for immediate rollback to Phase 3.1 (`9069392d`).

---

## 2. Active Override File (`/home/hatem/.local/state/openseo/compose.phase3.2.override.yaml`)

```yaml
services:
  open-seo-dev:
    environment:
      SAM_EXTERNAL_MCP_ENABLED: "false"
    ports:
      - "127.0.0.1:3002:${PORT:-3101}"
    volumes:
      - /home/hatem/projects/SEO-Dashboard-phase3.2-worktree:/app
      - /home/hatem/projects/SEO-Dashboard/.wrangler:/app/.wrangler
      - /home/hatem/projects/SEO-Dashboard/.dev.vars:/app/.dev.vars:ro
      - open_seo_dev_node_modules:/app/node_modules
      - open_seo_dev_pnpm_store:/pnpm/store
```

Key safety defaults preserved:

- `SAM_EXTERNAL_MCP_ENABLED=false`
- `OPENSEO_ALLOW_AUTO_MIGRATE=false`
- `AUTH_MODE=local_noauth`
- Both `127.0.0.1:3002->3101` and `127.0.0.1:3101->3101` published strictly on loopback (`127.0.0.1`).

---

## 3. Reproducible Start / Restart Procedure

### Validate merged configuration first

```bash
docker compose -p openseo \
  --project-directory /home/hatem/projects/SEO-Dashboard \
  --env-file /home/hatem/projects/SEO-Dashboard/.env.docker \
  -f /home/hatem/projects/SEO-Dashboard/compose.openseo.yaml \
  -f /home/hatem/.local/state/openseo/compose.phase3.2.override.yaml \
  config
```

### Start or restart ONLY `open-seo-dev` (preserving SearXNG and browser bridge)

```bash
docker compose -p openseo \
  --project-directory /home/hatem/projects/SEO-Dashboard \
  --env-file /home/hatem/projects/SEO-Dashboard/.env.docker \
  -f /home/hatem/projects/SEO-Dashboard/compose.openseo.yaml \
  -f /home/hatem/.local/state/openseo/compose.phase3.2.override.yaml \
  up -d --no-deps --no-build open-seo-dev
```

### Check status & health

```bash
docker ps --filter "name=openseo" --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
docker logs --tail 25 openseo-dev-app
curl -sS -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3002/sam/mcp
curl -sS -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3101/sam/mcp
```

Expected startup log line:

```text
[db-migration-guard] OK: All 88 local D1 migrations are already applied (latest: 0087_sam_wordpress_write_approvals.sql). Starting without running migrations.
```

---

## 4. Safe Rollback Procedures

- **Rollback runtime to Phase 3.1 (`9069392d`)** (no DB rollback required — zero migrations added in Phase 3.2):
  Substitute `compose.phase3.1.override.yaml` in the `up -d --no-deps --no-build open-seo-dev` command above.
- **Rollback database to pre-Phase 3.1 backup** (only if ever required):
  Follow `docs/operations/local-d1-migration-safety.md` using `/home/hatem/backups/openseo-phase3.1-pre-migration-2027-01-02/d1-pre-phase3.1-quiescent.sqlite` (SHA-256 `284987d5647a554330e9e8b80d8e34940aa4968ec1d751ba268f9f4d1d508d7a`).

---

## 5. Observed Controlled Restart Evidence (Phase 3.2)

- **Pre-restart backup check:** `sha256sum -c SHA256SUMS` passed (`OK` for both snapshots).
- **Pre-restart D1 integrity:** `PRAGMA quick_check=[('ok',)]`, `PRAGMA foreign_key_check=0`, `org=1`, `projects=11`, `user=1`, `d1_migrations=93`, `sam_sessions=88`, `rank_snapshots=9928`.
- **Restart result:** `openseo-dev-app` reached `healthy` in `28s` (`VITE v7.3.6 ready in 22186 ms`); `openseo-sam-browser-bridge` and `openseo-sam-searxng` remained running undisturbed (`Up 5 hours (healthy)`).
- **HTTP smoke checks:** `HTTP 200` on `/`, `/sam`, `/sam?tab=skills`, `/sam/mcp`, `/p/367587e1-0c77-4d58-a2f8-7d7a171adfcb/sam/mcp` (`127.0.0.1:3002`), and `/`, `/sam/mcp` (`127.0.0.1:3101`).
- **Post-restart browser check:** All 11 projects, GSC Insights (`65` clicks), Rank Tracking, Keyword Research, SE Ranking settings, and Global Settings (`v0.1.3`) verified intact with zero OpenSEO console or HTTP 4xx/5xx errors.
