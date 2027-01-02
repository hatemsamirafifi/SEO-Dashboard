# SAM External MCP & WordPress Integration — Phase 0 Baseline Verification

**Date:** 2027-01-01  
**Phase:** Phase 0 — Interoperability, Protocol Conformance & Security Validation  
**Scope:** Baseline Git, worktree, branch, PR merge, and master-plan reconciliation prior to running Phase 0 probes.

---

## 1. Canonical Repository & Isolated Worktree

| Item                              | Observed Value                                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Canonical repository              | `/home/hatem/projects/SEO-Dashboard`                                                                           |
| Canonical branch (left untouched) | `fix/seranking-gsc-keyword-resilience` at `f08297c8a084131a4db2a3a06139c6f8ca55752f`                           |
| PR #35 status                     | **`MERGED`** (`2027-01-01T13:00:04Z`) into `main`, merge commit **`de58ab4696eba41dbf95a79075ed8b21b38be428`** |
| Updated `origin/main`             | `de58ab4696eba41dbf95a79075ed8b21b38be428` (fetched cleanly from `origin`)                                     |
| Isolated Phase 0 worktree         | `/home/hatem/projects/SEO-Dashboard-phase0-worktree`                                                           |
| Phase 0 branch                    | `feat/sam-mcp-phase-0` tracking `origin/main` (`de58ab46`)                                                     |
| Secondary checkout (untouched)    | `/media/hatem/Driver E/SEO-Dashboard` (not modified)                                                           |
| Existing prunable worktrees       | 9 Windows-era entries (`1` on `C:`, `8` on `F:`) — **not pruned or modified**                                  |

### Verification of SAM Architecture Unchanged Since Audit

Command:

```bash
git -C /home/hatem/projects/SEO-Dashboard diff --stat fadd4f7f..origin/main -- \
  src/server/features/sam \
  src/client/features/sam \
  src/shared/samExternalMcp.ts \
  src/serverFunctions/samCapabilities.ts
```

**Observed output:** Empty diff (`0` files changed). The SAM architecture audited at `fadd4f7f` / `f08297c8` matches the merged `origin/main` (`de58ab46`) baseline identically.

---

## 2. Applicable Agent Instruction Files

Verified identical in canonical repo and Phase 0 worktree:

- `AGENTS.md` (engineering principles, SQLite/D1 + Postgres parity, Zod validation, TanStack server fn → service → repo, papercuts, Greptile review rules, TODO MCP rules)
- `CLAUDE.md` (identical copy)

---

## 3. Installed Runtime & Dependency Versions (`package.json`)

| Dependency                          | Pinned Spec                                                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@modelcontextprotocol/sdk`         | `1.29.0` (exports `Client`, `StreamableHTTPClientTransport`, `McpServer`, `WebStandardStreamableHTTPServerTransport`, `SSEClientTransport`, `StdioClientTransport`) |
| `ai`                                | `^6.0.258`                                                                                                                                                          |
| `zod`                               | `^4.6.7`                                                                                                                                                            |
| `wrangler`                          | `^4.105.0`                                                                                                                                                          |
| `vitest`                            | `^3.2.6`                                                                                                                                                            |
| JSON Schema validator (e.g., `ajv`) | **None installed** (only `zod`) — relevant gap for Phase 1 dynamic MCP `inputSchema` validation                                                                     |

`wrangler.jsonc` runtime settings:

- `compatibility_date`: `"2025-09-02"`
- `compatibility_flags`: `["nodejs_compat", "global_fetch_strictly_public"]`

---

## 4. Reconciliation with `SAM-Universal-MCP-Platform-Master-Plan.md`

- Location: `/home/hatem/projects/SEO-Dashboard/SAM-Universal-MCP-Platform-Master-Plan.md` (`41,013` bytes, ignored in Git via `.gitignore:72`).
- Document status: _"Approved roadmap / not yet implemented"_.
- Reconciled invariants carried into Phase 0 and revised Phase 1:
  1. **Universal MCP Core:** WordPress-specific semantics stay outside SAM's core agent loop and outside the generic MCP transport client.
  2. **Three Execution Modes:** `Analysis Only`, `Approval Mode` (default for writes), and `Autonomous Mode` (disabled until separate acceptance/security gates pass).
  3. **Action-Bound Approvals:** Every write approval binds actor, scope, connection/site identity, exact ability, target resource, payload/diff hash, base revision, catalog/credential version, expiry, and idempotency key.
  4. **Independent Verification & Uncertain Outcomes:** Never treat an HTTP/MCP success response alone as proof of persisted remote state; timeouts post-dispatch transition to `EXECUTION_UNCERTAIN` / `outcome_unknown` for reconciliation.
  5. **Free-First & Cache-First Research:** Research remains functional with zero WordPress, GSC, or GA4 credentials.

---

## 5. Docker Host Baseline

- Docker Engine: `29.10.2`
- Docker Compose: `v5.8.1`
- Running OpenSEO services (preserved completely untouched):
  - `openseo-dev-app` (`127.0.0.1:3101->3101/tcp`, healthy)
  - `openseo-sam-browser-bridge` (`4310/tcp`, healthy)
  - `openseo-sam-searxng` (`8080/tcp`, healthy)
- Pre-check confirmed loopback ports `18081` and `18082` were free for the disposable Phase 0 WordPress harness.
- Existing `openseo_*` Docker networks (`openseo_default`, `openseo_sam_browser_egress`, `openseo_sam_browser_ipc`, `openseo_sam_search_egress`, `openseo_sam_search_ipc`) are never joined or altered by the Phase 0 harness.
