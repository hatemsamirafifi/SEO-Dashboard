# OpenSEO Phase 3.2 — Baseline Audit

**Date:** 2027-01-02
**Phase 3.2 Worktree:** `/home/hatem/projects/SEO-Dashboard-phase3.2-worktree`
**Branch:** `feat/sam-mcp-phase-3.2` (branched cleanly from `feat/sam-mcp-phase-3.1` @ `9069392d`)
**Previous Verified Code Commit (Phase 3.1):** `586a5a83`
**Phase 3.2 Verified Code Commit:** `b7ed6591ee30a5a28140e523c840368f1c33ebdb` (`b7ed6591`, tree `d1dde75b603990a5d7dbd91a4d69d3622c8e04c6`)
**Companion Plugin:** `openseo-wordpress-companion` `1.1.1`
**Reproducible ZIP SHA-256:** `ac8018079cb85359a96a2741e2e99fd44a471558007903830f6a43a4f797c3d2`

---

## 1. Git Worktree & Branch Inventory (Preserved Untouched)

| Worktree Path                                          | Branch                                 | HEAD                       | Status                   |
| ------------------------------------------------------ | -------------------------------------- | -------------------------- | ------------------------ |
| `/home/hatem/projects/SEO-Dashboard`                   | `fix/seranking-gsc-keyword-resilience` | `f08297c8`                 | Clean (untouched)        |
| `/home/hatem/projects/SEO-Dashboard-phase0-worktree`   | `feat/sam-mcp-phase-0`                 | `95aeb143`                 | Preserved (untouched)    |
| `/home/hatem/projects/SEO-Dashboard-phase1-worktree`   | `feat/sam-mcp-phase-1`                 | `39381b3c`                 | Preserved (untouched)    |
| `/home/hatem/projects/SEO-Dashboard-phase2-worktree`   | `feat/sam-mcp-phase-2`                 | `77a04f9c`                 | Preserved (untouched)    |
| `/home/hatem/projects/SEO-Dashboard-phase3-worktree`   | `feat/sam-mcp-phase-3`                 | `48ebeca6`                 | Preserved (untouched)    |
| `/home/hatem/projects/SEO-Dashboard-phase3.1-worktree` | `feat/sam-mcp-phase-3.1`               | `9069392d`                 | Preserved (untouched)    |
| `/home/hatem/projects/SEO-Dashboard-phase3.2-worktree` | `feat/sam-mcp-phase-3.2`               | `b7ed6591` (+ docs commit) | Active Phase 3.2 runtime |

`origin/main` was fetched read-only and points to `de58ab4696eba41dbf95a79075ed8b21b38be428`, which is the exact merge base of the entire Phase 0–3.2 chain.

---

## 2. Active Docker & Runtime State (Pre-Phase 3.2)

- **Compose project:** `openseo` (`/home/hatem/projects/SEO-Dashboard/compose.openseo.yaml`)
- **Pre-Phase 3.2 override:** `/home/hatem/.local/state/openseo/compose.phase3.1.override.yaml`
- **Services:**
  - `openseo-dev-app` (`open-seo-dev:local`): healthy, `127.0.0.1:3101->3101/tcp` and `127.0.0.1:3002->3101/tcp`, `SAM_EXTERNAL_MCP_ENABLED=false`, `OPENSEO_ALLOW_AUTO_MIGRATE=false`
  - `openseo-sam-browser-bridge` (`open-seo-sam-browser-bridge:local`): healthy, `4310/tcp` internal
  - `openseo-sam-searxng` (`ghcr.io/searxng/searxng:latest`): healthy, `8080/tcp` internal
- **Disposable WordPress fixture containers** (`compose.wp-mcp-phase0.yaml`): `openseo-wp-mcp-phase0-{db,site-a,site-b}` stopped (`Exited (0)`) at start and end of Phase 3.2.
- **Persistent volumes:** `openseo_open_seo_dev_node_modules`, `openseo_open_seo_dev_pnpm_store`.
- **Persistent state bind mounts:** `/home/hatem/projects/SEO-Dashboard/.wrangler` -> `/app/.wrangler`, `/home/hatem/projects/SEO-Dashboard/.dev.vars` -> `/app/.dev.vars:ro`.

---

## 3. Database & Backup Baseline

- **Active D1 SQLite DB:** `/home/hatem/projects/SEO-Dashboard/.wrangler/state/v3/d1/miniflare-D1DatabaseObject/8776b4b8f1ef4325faa1c4edcc1d76726313abcd813c380a6b567bfe699b1f34.sqlite` (`2,107,219,968` bytes)
- **Migrations:** `88/88` Drizzle SQL files applied (`93` rows in `d1_migrations`, latest `0087_sam_wordpress_write_approvals.sql`; 5 extra historical rows from Oct–Nov 2026 documented during Stage B activation).
- **Integrity:** `PRAGMA quick_check` = `ok`, `PRAGMA foreign_key_check` = `0` rows.
- **Verified record counts:** `organization=1`, `projects=11`, `user=1`, `sam_sessions=88`, `rank_snapshots=9928`.
- **Pre-migration backups verified (`sha256sum -c` OK):**
  - `/home/hatem/backups/openseo-phase3.1-pre-migration-2027-01-02/d1-pre-phase3.1.sqlite`
  - `/home/hatem/backups/openseo-phase3.1-pre-migration-2027-01-02/d1-pre-phase3.1-quiescent.sqlite`
  - Shared SHA-256: `284987d5647a554330e9e8b80d8e34940aa4968ec1d751ba268f9f4d1d508d7a`

---

## 4. Prior Accepted Defects Targeted by Phase 3.2

1. Standalone `/sam` sidebar auto-switched into the remembered project's `SamSidebarPanel`, causing the sidebar `MCP Manager` link to point to `/p/$projectId/sam/mcp` instead of `/sam/mcp?scope=standalone`.
2. Scope switching on `/sam/mcp` kept query parameters (`/sam/mcp?scope=project&projectId=...`) instead of navigating canonically to `/p/$projectId/sam/mcp`.
3. `SamSkillsTab.tsx` rendered literal Markdown backticks around `` `SKILL.md` ``.
4. Create/import inputs in `SamSkillsTab.tsx` lacked explicit `aria-label` attributes.
5. Need for a unified live protocol integration suite covering simultaneous generic MCP + WordPress Companion `1.1.1` connections, full lifecycle, SAM dynamic capabilities, and controlled Docker runtime durability.
