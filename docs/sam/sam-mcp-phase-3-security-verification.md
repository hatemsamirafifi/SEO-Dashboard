# SAM Universal MCP & WordPress — Phase 3 Security Verification

**Branch:** `feat/sam-mcp-phase-3`
**Companion Plugin:** `openseo-wordpress-companion` `1.1.0` (SHA-256 `11788a30a75f9f19813e1d639863b85c284cd9e78922e2ecb661497e3b18d61f`)
**Default posture:** `SAM_EXTERNAL_MCP_ENABLED=false`, egress mode `"disabled"`, `execution_mode="analysis_only"`.

## 1. Security Invariants Verified

| Invariant                                         | Enforcement Layer                                                                  | Evidence                                                                                         |
| ------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Reader cannot access `/write` server or mutations | WordPress `Permissions::can_access_write_mcp_server()` + ability callbacks         | PHP unit test (`PASS`) + Live Site A (`readerDeniedOnWriteServer: true`)                         |
| Writer cannot bypass via native WP REST API       | `openseo_draft_writer` omits `edit_posts`, `edit_pages`, `publish_*`, `delete_*`   | Live Site A `POST /wp-json/wp/v2/posts` → HTTP `403` (`nativeRestWriteDeniedStatus: 403`)        |
| Publishing / scheduling forbidden                 | Server forces `post_status=draft`; rejects `status`/`post_status`/`post_date` keys | PHP unit test (`PASS`) + Live Site A (`status: "publish"` rejected `isError: true`)              |
| Published content cannot be mutated directly      | OpenSEO `proposal_only` + WP `post_status === 'draft'` check                       | Live Site A post `6` content & SEO rejected (`isError: true`) + Chrome E2E (`proposal_only`)     |
| Elementor layout/content protection               | `Builder_Inspector::assert_safe_for_draft_mutation()` on WordPress server          | PHP unit test (`PASS`) + Live Site A page `10` rejected (`isError: true`)                        |
| Arbitrary/unknown SEO keys rejected               | JSON Schema `additionalProperties: false` + Zod `z.strictObject` + PHP allowlist   | PHP unit tests (`PASS`) + M3/M4 schema tests                                                     |
| LLM cannot self-approve or execute writes         | `wp_propose_*` tools expose only proposal creation (`pending` / `proposal_only`)   | Code inspection + M4 tests + `SamWordPressApprovalQueue` server-backed actions                   |
| Autonomous mode hard-blocked                      | `SamExternalMcpRepository.setExecutionMode` + UI `<option disabled>`               | M3 repository tests + Chrome E2E                                                                 |
| Duplicate execution prevented                     | Atomic conditional `UPDATE ... RETURNING *` + WP `(blog_id, idempotency_key)`      | Live Site A (`idempotentReplayVerified: true`, `idempotencyConflictVerified: true`) + Chrome E2E |
| Stale revision / concurrent edit detected         | Deterministic SHA-256 `concurrency_token` + MySQL `GET_LOCK`                       | Live Site A (`staleTokenRejected: true`) + Chrome E2E (`/bump-draft/101`)                        |
| Cross-origin / cross-site isolation               | Gateway `expectedOrigin` check + scoped connection registry                        | Live (`crossOriginRejectedStatus: 400`, `INVALID_ENDPOINT`) + Chrome E2E standalone isolation    |
| Gateway outage fails closed (no direct fallback)  | `createPinnedGatewayFetch` throws `ExternalMcpEgressError("EGRESS_BLOCKED")`       | Live (`gatewayOutageFailClosed: true`) + Chrome E2E (`/stop-gateway`)                            |
| Zero credential leakage & clean teardown          | Encrypted at rest; never rendered in DOM/logs/transcripts                          | Live temp creds revoked (`REVOKED=2` each site), JSON deleted, Chrome E2E DOM assertion          |
| Generic dispatch wrappers blocked                 | `isExternalMcpDispatchWrapper` + non-wrapper allowlist in `writeExecution`         | M3 + Phase 1/2 regression suites                                                                 |

## 2. Live Runtime Credential Hygiene

- Disposable WordPress Sites A & B were upgraded cleanly to `1.1.0` (`wpa_openseo_mcp_receipts` / `wpb_openseo_mcp_receipts` created).
- Temporary users `sam_writer_a` / `sam_writer_b` (`openseo_draft_writer`) used ephemeral Application Passwords written solely to gitignored `tests/fixtures/wordpress-mcp/artifacts/phase3-runtime-credentials.json` (`mode 0600`).
- Immediately after `samWordPressLiveWriteGateway.integration.test.ts` passed (`1/1`, `9.20s`), both sites revoked `2` temp Application Passwords (`REVOKED=2`), `phase3-runtime-credentials.json` was deleted (`YES`), and all three disposable WP containers were stopped cleanly (`Exited (0)`).

## 3. Open Security & Pre-Production Notes

- **MySQL advisory lock boundary:** `GET_LOCK` serializes concurrent OpenSEO Companion writes to the same post, while native WP Admin editors bypass it. Re-checking `concurrency_token` immediately before write + `readback_verified` minimizes the race window, but full WP Admin locking is not possible without altering core WordPress.
- **Public HTTPS & live Multisite staging:** Disposable loopback/TLS-fixture tests do **not** replace verification over public HTTPS TLS certificates and a live multi-subsite Multisite network before production enablement.
- **Production default preserved:** `SAM_EXTERNAL_MCP_ENABLED` stays `false` / `"disabled"`.
