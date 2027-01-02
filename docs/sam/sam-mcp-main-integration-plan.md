# OpenSEO — Main Integration & Rollback Plan (Phase 0–3.2, P3.2-T07)

**Audit Mode:** Read-only (`git fetch origin` + side-effect-free `git merge-tree --write-tree`; zero local branch mutations, zero pushes, zero PRs, zero merges).

---

## 1. Ancestry & Conflict Analysis

- **`origin/main` SHA:** `de58ab4696eba41dbf95a79075ed8b21b38be428`
- **Merge base (`origin/main` ↔ `feat/sam-mcp-phase-3.2`):** `de58ab4696eba41dbf95a79075ed8b21b38be428` (exact match)
- **Commits only on `origin/main` (`HEAD..origin/main`):** **`0`** (zero concurrent drift on `origin/main`)
- **Commits on `feat/sam-mcp-phase-3.2` (`origin/main..HEAD`):** **`35` linear commits** (plus final Phase 3.2 docs commit)
- **`git merge-tree --write-tree origin/main HEAD`:**
  - Exit code: **`0`**
  - Resulting tree: **`d1dde75b603990a5d7dbd91a4d69d3622c8e04c6`** (byte-identical to `b7ed6591^{tree}`)
  - **Merge conflicts:** **`0`** (clean fast-forward)

---

## 2. Unmerged Phase Branch Chain

| Branch                   | HEAD                       | Tree Prefix    | Commits Ahead of `origin/main` |
| ------------------------ | -------------------------- | -------------- | ------------------------------ |
| `feat/sam-mcp-phase-0`   | `95aeb143`                 | `7d8f91cd9f61` | `1`                            |
| `feat/sam-mcp-phase-1`   | `39381b3c`                 | `906a81ae3683` | `11`                           |
| `feat/sam-mcp-phase-2`   | `77a04f9c`                 | `cc4605f7c113` | `18`                           |
| `feat/sam-mcp-phase-3`   | `48ebeca6`                 | `4a27267a96a7` | `27`                           |
| `feat/sam-mcp-phase-3.1` | `9069392d`                 | `b8c8c3f9f26c` | `34`                           |
| `feat/sam-mcp-phase-3.2` | `b7ed6591` (+ docs commit) | `d1dde75b6039` | `35` (+1 docs)                 |

Because each phase branched linearly from the previous one, merging **`feat/sam-mcp-phase-3.2`** into `main` lands the complete, verified Phase 0–3.2 history in a single reviewable PR. No earlier phase branches should be merged separately or deleted until after post-merge verification and explicit operator sign-off.

---

## 3. Migration Parity & Compatibility

All migrations added across Phase 0–3.2 are **purely additive** (zero destructive alters or drops; Phase 3.1 & 3.2 added zero new migrations):

| SQLite / D1 (`drizzle/`)                 | Postgres (`drizzle-pg/`)                 | Contents                                                                                                                           |
| ---------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `0085_sam_external_mcp.sql`              | `0062_sam_external_mcp.sql`              | 7 `sam_mcp_*` tables (`connections`, `legacy_quarantine`, `credentials`, `tools`, `tool_grants`, `operations`, `operation_events`) |
| `0086_sam_wordpress_read.sql`            | `0063_sam_wordpress_read.sql`            | 3 `sam_wordpress_*` tables (`sites`, `detected_plugins`, `content_types`)                                                          |
| `0087_sam_wordpress_write_approvals.sql` | `0064_sam_wordpress_write_approvals.sql` | 3 `ALTER TABLE sam_wordpress_sites ADD` write-scope columns + 2 `sam_mcp_approval*` tables                                         |

No schema collisions exist with any tables on `origin/main`. Note: `drizzle-pg/0062`–`0064` must receive a staging Postgres dry-run prior to deploying any Postgres environment.

---

## 4. Docker & Runtime Dependencies

- `compose.openseo.yaml` and `Dockerfile.dev`: **unchanged** from `f08297c8` / `origin/main`.
- `compose.mcp-gateway.yaml`: **strictly additive overlay**; defaults `SAM_EXTERNAL_MCP_ENABLED` to `false`. Not loaded by default local startup.
- Existing `openseo` containers (`openseo-dev-app`, `openseo-sam-browser-bridge`, `openseo-sam-searxng`), volumes, `.wrangler`, `.dev.vars`, and `.env.docker` remain fully compatible.

---

## 5. Recommended Safe Integration Sequence (Requires Explicit Approval)

1. Re-run `git fetch origin` immediately before integration to verify `origin/main` has not moved.
2. Push `feat/sam-mcp-phase-3.2` and open a single draft PR targeting `main` (preserving `SAM_EXTERNAL_MCP_ENABLED=false` as default).
3. Wait for CI checks + maintainer review (especially migrations `drizzle/0085`–`0087` and `drizzle-pg/0062`–`0064`, plus `compose.mcp-gateway.yaml`).
4. Before any staging/production rollout, complete the 5 pre-production gates listed in `sam-wordpress-live-verification-report.md` Section 7.
5. Merge via standard PR merge (keeping all phase worktrees archived until post-merge stability is confirmed).

## 6. Rollback Plan

- **Application rollback (safe & immediate):** Revert the merge commit on `main` (or switch local override back to `compose.phase3.1.override.yaml` or base `compose.openseo.yaml`). Because `SAM_EXTERNAL_MCP_ENABLED` defaults to `false`, the additive tables remain completely inert.
- **Database rollback (local D1):** Stop `open-seo-dev`, verify backup SHA-256 (`284987d5647a554330e9e8b80d8e34940aa4968ec1d751ba268f9f4d1d508d7a`), move active `.sqlite`/`-wal`/`-shm` aside, restore `d1-pre-phase3.1-quiescent.sqlite`, and restart base `compose.openseo.yaml`.
