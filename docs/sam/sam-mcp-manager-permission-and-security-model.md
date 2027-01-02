# OpenSEO Universal MCP Manager — Permission & Security Model (Phase 3.1)

**Branch:** `feat/sam-mcp-phase-3.1`
**Default production posture:** `SAM_EXTERNAL_MCP_ENABLED=false` (egress mode `"disabled"`, connection `execution_mode="analysis_only"`).

---

## 1. Layered Authorization & Isolation

Every MCP Manager server function enforces:

1. Authenticated session (`requireAuthenticatedContext` middleware).
2. Strict Zod schema validation (`z.strictObject` rejecting unexpected keys).
3. Explicit scope verification (`repo.assertAuthorizedScope(scope, actorUserId)`):
   - **Standalone SAM:** strictly scoped to `(organizationId, ownerUserId)` — no cross-user leakage even within the same organization.
   - **Project-scoped:** strictly scoped to `(organizationId, projectId)` with active non-archived project membership check.
   - **Organization-level shared connections:** intentionally disabled/unavailable in Phase 3.1 until explicit multi-user ownership/grant rules are approved.
4. No UI toggle can bypass server-side egress policy, tool allowlists, credential encryption, or WordPress-side role capabilities.

## 2. Transport & Configuration Import Security

| Transport / Input                                            | Runtime Status | Enforcement                                                                     |
| ------------------------------------------------------------ | -------------- | ------------------------------------------------------------------------------- |
| Streamable HTTP (`https://`)                                 | **Supported**  | SSRF validation + pinned egress gateway (zero direct fallback)                  |
| Legacy SSE (`https://`)                                      | **Supported**  | SSRF validation + pinned egress gateway (zero direct fallback)                  |
| `stdio` / `command` / `args` / `npx` / `uvx` / `docker exec` | **Blocked**    | Rejected in parser and server handler (`UNSUPPORTED_TRANSPORT`); never executed |
| `ws://` / `wss://` WebSocket                                 | **Blocked**    | Rejected in parser and server handler (`UNSUPPORTED_TRANSPORT`)                 |
| Plain `http://`                                              | **Blocked**    | Rejected (`HTTPS_REQUIRED`) outside explicit test-only loopback fixtures        |

- **Standard MCP JSON Import (`importExternalMcpJsonFn`):** strips all `Authorization`, API key, token, secret, cookie, password, and embedded `env` credentials; imported connections always start `disabled` and never echo secrets.
- **Redacted JSON Export (`exportRedactedMcpJsonConfig`):** replaces every bearer token, Basic credential, and API key header value with `<REDACTED>`.

## 3. Tool Classification, Untrusted Annotations & Approval Invalidation

- Remote MCP tool descriptions and annotations are treated as **untrusted data**.
- Newly discovered or unclassified tools receive **no** grant by default and **cannot** receive `allow_write_with_approval` (`setScopedExternalMcpToolGrant` rejects non-eligible tools with `PERMISSION_DENIED`).
- Schema changes, catalog refreshes, credential rotation, credential revocation, endpoint/transport edits, connection disable/disconnect, switching execution mode back to `analysis_only`, and revoking a tool grant automatically transition affected `pending` / `approved` approvals to **`stale`** (`APPROVAL_STALE`).

## 4. WordPress Companion `1.1.1` Draft-Write Security Controls

| Control                                    | Enforcement                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Draft-only mutations                       | Hardcoded `post_status = 'draft'`; `status`, `post_status`, `post_date`, `post_author`, etc. rejected                                                                                                                                                                                                            |
| No publishing or scheduling                | Blocked at OpenSEO policy layer, approval UI, and WordPress server                                                                                                                                                                                                                                               |
| No published-content mutation              | Stored strictly as `proposal_only` in OpenSEO; rejected server-side on WordPress                                                                                                                                                                                                                                 |
| No Elementor layout mutation               | `Builder_Inspector::assert_safe_for_draft_mutation()` rejects Elementor-managed posts/pages (`409`)                                                                                                                                                                                                              |
| Autonomous mode locked                     | Disabled in UI and hard-rejected by `SamExternalMcpRepository.setExecutionMode()`                                                                                                                                                                                                                                |
| Atomic concurrency (Phase 3.1-A)           | `GET_LOCK` + InnoDB engine check + `START TRANSACTION` + `FOR UPDATE` locks on `posts`, `postmeta`, `term_relationships` + post-lock cache flush + native `_edit_lock` check (`409 openseo_editor_lock_active`) + post-write invariant check before `COMMIT` + deferred post-commit `save_post` (SEO patch only) |
| Strict SEO write allowlist (Phase 3.1-A.1) | **7 self-contained fields only**: `seo_title`, `meta_description`, `focus_keyword`, `canonical_url` (high-impact), `robots` (high-impact), `og_title`, `og_description`. `og_image`, `twitter_title`, `twitter_description`, and `structured_data_summary` are **disabled for writes**.                          |
| Safe connection deletion                   | Requires exact typed connection name and blocks deletion (`PERMISSION_DENIED`) while any approval is in `dispatching` or `reconciling` state.                                                                                                                                                                    |

## 5. Activity Log & Secret Redaction

- Operation events and approval events are merged across the active scope and sanitized via `redactSensitiveText()` before returning to the client.
- Credentials, Application Passwords, bearer tokens, and raw `authorization` headers are never returned by any server function or rendered in the DOM.
- UI distinguishes `configured`, `disabled`, `connected`, `degraded`, `unauthorized`, `unreachable`, and `disconnected` states — never showing a false `connected` status when egress is disabled or health checks fail.
