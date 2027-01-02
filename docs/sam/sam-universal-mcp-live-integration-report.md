# OpenSEO Phase 3.2 — Universal MCP Live Integration Report (P3.2-T03 & T05)

**Verified Code Commit:** `b7ed6591ee30a5a28140e523c840368f1c33ebdb` (`b7ed6591`)
**New Test Suite:** `src/server/features/sam/mcp/samPhase32LiveIntegration.test.ts`
**Global Active Runtime Safety:** `SAM_EXTERNAL_MCP_ENABLED=false` remained enforced on `openseo-dev-app` throughout all tests.

---

## 1. Test Environment (Isolated & Disposable)

- Real standards-compliant remote MCP servers built with `@modelcontextprotocol/sdk` (`McpServer` + `StreamableHTTPServerTransport`) over real HTTPS/TLS certificates (`createGatewayTestCerts`).
- Real pinned outbound egress gateway (`docker/sam-mcp-gateway/server.mjs`) enforcing caller token authentication, origin binding, and SSRF protection.
- Real SQLite D1 schema initialized with migrations `0085_sam_external_mcp.sql`, `0086_sam_wordpress_read.sql`, and `0087_sam_wordpress_write_approvals.sql`.
- Simultaneous live WordPress Companion `1.1.1` Sites A & B (Yoast `28.0` and Rank Math `1.0.285`) on disposable loopback ports `18081` / `18082`.

---

## 2. End-to-End Universal MCP Workflow Verified (Real Protocol)

| Step                            | Verification                                                                        | Observed Result                                                                                                                                         |
| ------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compatible JSON Import          | `parseStandardMcpJsonConfig()` with valid HTTPS + `stdio` + `wss://`                | `1` candidate accepted with Bearer secret stripped; `2` rejected with `UNSUPPORTED_TRANSPORT`                                                           |
| Add Server + Encryption at Rest | `repo.createConnection()` + raw SQLite `SELECT ciphertext FROM sam_mcp_credentials` | Both connections persisted; zero plaintext secrets stored in DB                                                                                         |
| Redacted Export                 | `exportRedactedMcpJsonConfig()`                                                     | Zero secrets leaked; `<REDACTED>` placeholder emitted                                                                                                   |
| Test Connection                 | `probeExternalMcpConnection()` via pinned gateway                                   | Both servers returned `status: "ok"`, `toolCount: 1`                                                                                                    |
| Tool Discovery                  | `SamExternalMcpDiscoveryService.refreshCatalog()`                                   | Catalog populated with `lookup_seo_signal` (project) and `lookup_open_web_signal` (standalone)                                                          |
| Default-Deny Pre-Grant          | `buildAuthorizedExternalMcpToolset()` before grant                                  | `0` tools exposed to SAM                                                                                                                                |
| Tool Grants                     | `repo.setToolGrant()` with `allow_read` + matching `schemaFingerprint`              | Tools become available strictly inside matching scope                                                                                                   |
| SAM Tool Selection              | `prepareSam3TurnBootstrap()` on project & standalone sessions                       | Project SAM sees only `lookup_seo_signal`; Standalone SAM sees only `lookup_open_web_signal`; `project-a2` sees `0` tools                               |
| Real Tool Execution             | Execute AI SDK tool returned by `prepareSam3TurnBootstrap()`                        | Real JSON-RPC calls hit TLS MCP upstreams and return untrusted wrapped results                                                                          |
| Activity Logging & Redaction    | `repo.listRecentActivityForScope()`                                                 | Events persisted in both scopes with zero plaintext tokens                                                                                              |
| Credential Rotation             | `repo.rotateCredential()` (`v1 -> v2`)                                              | Old credential row marked `revoked_at`, new row active; `v1` fails `401` at upstream, `v2` succeeds                                                     |
| Failure Recovery                | Simulated HTTP `503` upstream outage -> restore                                     | Probe returns error; `deriveExternalMcpHealthState` reports `degraded`/`unreachable`; recovers cleanly after restore                                    |
| Schema Drift Invalidation       | Upstream schema upgraded (`v1 -> v2`) + `refreshCatalog()`                          | Prior grant invalidated; subsequent execution returns `PERMISSION_DENIED` until re-reviewed                                                             |
| Permission Revocation           | Explicit `deny` grant + disabled connection across all 6 entry points               | `chat_project`, `chat_standalone`, `skill`, `workflow`, `direct_api`, `resumed_session` all return `PERMISSION_DENIED`                                  |
| Global Kill Switch              | `SAM_EXTERNAL_MCP_ENABLED=false`                                                    | Returns `EGRESS_BLOCKED` before touching DB (`assertAuthorizedScope` not called)                                                                        |
| Safe Deletion                   | `repo.deleteConnection()`                                                           | Cascades `sam_mcp_credentials`, `sam_mcp_tools`, `sam_mcp_tool_grants`, `sam_mcp_operations` to `0` rows; leaves unrelated standalone connection intact |

---

## 3. Simultaneous Multi-Server Verification (Generic MCP + Live WordPress `1.1.1`)

Executed concurrently through the real pinned gateway:

- Generic TLS MCP Server A (`lookup_seo_signal`)
- Live WordPress Companion `1.1.1` Site A (`http://127.0.0.1:18081/wp-json/openseo-mcp/v1/mcp`)
- Live WordPress Companion `1.1.1` Site B (`http://127.0.0.1:18082/wp-json/openseo-mcp/v1/mcp`)

Result: **`1 passed` (`204ms`–`781ms`)** — each response matched strictly its own origin and identity with zero cross-origin bleed.

---

## 4. SAM Dynamic Capability & Skill Isolation (P3.2-T05)

- **Custom Skill escalation blocked:** A custom skill requesting `toolB.modelAlias` (other scope) and `ungranted_mcp_tool` received strictly the intersection with authorized tools (`web_search`, `toolA.modelAlias`).
- **Built-in skills intact:** `human-first-seo-writer`, `wordpress-draft-workflow`, and `wordpress-seo-read-audit` all verified present with `budgetPolicy: "free_first"`.
- **Intent gating preserved:** Generic external MCP tools are only selected when the prompt explicitly requests connected/external MCP usage, preserving free-first and cache-first SEO defaults.
- **Full regression & live E2E note:** After disposable WP credentials were revoked and containers stopped, `pnpm test` ran the generic real-protocol suite live (passed) and honestly reported the gated live-WP subtest as `1 skipped`.

---

## 5. Browser E2E Coverage

- `e2e/sam-mcp-manager.spec.ts`: **`1 passed` (`23.0s`)** — 8 sections, CRUD, JSON import/export with `UNSUPPORTED_TRANSPORT` rejection, Arabic RTL, mobile layout, canonical scope switcher, `SKILL.md` markup.
- `e2e/sam-external-mcp.spec.ts`: **`1 passed` (`22.3s`)** — scope isolation, secret non-rendering, truthful disabled banner _(note: initial cold-start run hit 30s `waitForURL` timeout before passing cleanly on retry)._
