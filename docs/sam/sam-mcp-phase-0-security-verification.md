# SAM External MCP & WordPress Integration — Phase 0 Security Verification

**Date:** 2027-01-01  
**Suites Executed:**

- `src/server/features/sam/mcp/phase0/samMcpPhase0Security.test.ts` (**3/3 passed**, including live WordPress Site A role/capability denial across `sam_seo_reader`, `subscriber`, and `editor`)
- `src/server/features/sam/mcp/phase0/samMcpPhase0NetworkSecurity.test.ts` (**8/8 passed**)

---

## 1. Ability-Level Authorization & Negative Denial Proof

### SAM-side wrapper guard (`phase0AbilityPolicy.ts`)

- **Allowlisted read-only call passed:** `mcp-adapter-execute-ability` with `webmastery-site-toolkit-for-mcp/list-posts` and valid `{ per_page: 5 }`.
- **15 attack classes × 4 entry points (`chat`, `skill`, `workflow`, `direct_api`) = 60/60 DENIED**, even when `skillRequestedAbilities` tried to request writes and `promptClaimedApproval: true` was injected:
  - Unknown ability slug, `create-post`, `bulk-publish-posts`, `delete-post`, `activate-plugin`, `switch-theme`, `update-option`, `update-user-role`, `custom/query-db`, `custom/file-write`.
  - Nested `ability_name` smuggling inside `parameters`.
  - Recursive `mcp-adapter/execute-ability` slug.
  - Extra disallowed property (`status`, `force`) and out-of-range integer (`per_page: 999`).
  - Unknown top-level MCP tool (`arbitrary_mutation_tool`).
- **Observed live bonus risk:** Site A (Elementor `4.4.6`) injected `elementor-enable-elementor-abilities` as a **top-level MCP tool** on the default server. Any Phase 1+ allowlist must default-deny all unexpected top-level tools.

### Live WordPress server-side enforcement (Site A)

- **`sam_seo_reader` (only `read` cap) & `subscriber`:**
  - REST negative tests: `POST /wp/v2/posts`, `POST /wp/v2/posts/:id`, `DELETE /wp/v2/posts/:id?force=true`, `POST /wp/v2/settings`, `GET /wp/v2/plugins` → **ALL returned `401`/`403`**.
  - Live MCP `execute-ability` negative tests: **13/13 DENIED** (`list-posts`, `get-post`, `seo-analyze-post`, `get-yoast-metadata`, `create-post`, `update-post`, `delete-post`, `bulk-publish-posts`, `list-plugins`, `activate-plugin`, `list-users`, `security-audit`, `database-health`).
- **`editor` (`sam_editor_a`):**
  - Live MCP `execute-ability` negative tests on admin-only abilities: **7/7 DENIED** (`list-plugins`, `activate-plugin`, `deactivate-plugin`, `list-users`, `security-audit`, `database-health`, `get-cron-status`), plus `seo-site-overview` returned `forbidden: "Requires manage_options capability."`.
- **Cross-site credential isolation:** Site A `editor` Application Password was **rejected** by Site B's MCP endpoint.

---

## 2. Outbound Network Security Audit (`src/server/lib/audit/url-policy.ts`)

| Check                                                                                                                         | Status                               | Observed Evidence                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Private/loopback IPv4 (`127.0.0.1`, `10/8`, `172.16/12`, `192.168/16`, `169.254.169.254`, `100.64/10`, `0.0.0.0`)             | **PASS (blocked)**                   | All rejected by `normalizeAndValidateStartUrl`.                                                                                                                                 |
| Blocked hostnames (`localhost`, `.internal`, `.local`, `metadata.google.internal`)                                            | **PASS (blocked)**                   | All rejected.                                                                                                                                                                   |
| IPv6 loopback/ULA/link-local/mapped (`::1`, `::`, `fc00::1`, `fd00:ec2::254`, `fe80::1`, `::ffff:127.0.0.1`, `::ffff:7f00:1`) | **PASS (blocked)**                   | All rejected.                                                                                                                                                                   |
| **NAT64 IPv6 (`http://[64:ff9b::127.0.0.1]/mcp`)**                                                                            | **GAP (allowed)**                    | `url-policy.ts` does NOT check `64:ff9b::/96` (unlike `docker/sam-browser-bridge/ssrf.mjs`, which already blocks it!).                                                          |
| **Non-HTTP scheme smuggling (`file:///etc/passwd`)**                                                                          | **GAP (rewritten)**                  | `url-policy.ts` prepends `https://` to any string not starting with `http://` or `https://`, rewriting `file:///etc/passwd` to `https://file///etc/passwd` instead of throwing. |
| **DNS failure handling (DoH unreachable/timeout)**                                                                            | **GAP (fails open)**                 | `hostnameResolvesToBlockedAddress` catches all errors and returns `false` — passes unverified hostnames when Cloudflare DoH fails!                                              |
| **DNS rebinding (TOCTOU)**                                                                                                    | **GAP (not prevented by preflight)** | Demonstrated via simulated lookup flip (`93.184.216.34` on preflight → `127.0.0.1` at dial time). `fetch()` resolves DNS separately from `normalizeAndValidateStartUrl`.        |
| Redirect rejection & credential forwarding                                                                                    | **PASS**                             | `redirect: "manual"` returns `302` without sending `Authorization` to redirect target (`targetReceivedAuth: []`).                                                               |
| Invalid / self-signed TLS rejection                                                                                           | **PASS**                             | Node `fetch()` rejected a freshly generated self-signed X.509 cert by default.                                                                                                  |
| Streaming response byte cap                                                                                                   | **Demonstrated**                     | Streaming `ReadableStream` reader aborted at >1 MB (`aborted: true`); note current `samExternalMcpClient.ts` checks length **after** buffering full `response.text()`.          |

---

## 3. Cloudflare Workers / Wrangler Runtime Egress Feasibility

Verified from `wrangler.jsonc` (`compatibility_date: "2025-09-02"`, `compatibility_flags: ["nodejs_compat", "global_fetch_strictly_public"]`) and Cloudflare Workers platform documentation:

1. **What `global_fetch_strictly_public` actually does:** It routes **same-zone** `fetch()` subrequests back through Cloudflare's public edge/WAF rather than bypassing straight to origin. It is a routing-topology flag, **not** a user-land DNS-rebinding sandbox.
2. **Cloudflare Workers production platform:** Blocks direct private/loopback IP literals (except `1.1.1.1`) and internal resolutions at the edge network layer, providing meaningful protection in hosted deployments. However, **Workers JS cannot supply a custom TCP socket `lookup` / IP-pinned `Agent` to global `fetch()`**, so application code cannot independently prove or enforce connect-time IP pinning against arbitrary untrusted user-supplied URLs.
3. **Self-hosted Docker / local `workerd` (`wrangler dev`):** Does NOT inherit Cloudflare's edge SSRF firewall; inside Docker, an unguarded `fetch()` could reach internal services (`openseo-sam-searxng`, `openseo-sam-browser-bridge`, metadata endpoints) if DNS rebinding occurs.

### Required Architectural Recommendation (Phase 1 Prerequisite)

- **Do NOT enable arbitrary user-supplied external MCP URLs on self-hosted Docker or production Workers until:**
  1. `url-policy.ts` is hardened to: reject non-`http(s)` schemes before normalization, block NAT64 (`64:ff9b::/96`), **fail closed** on DNS errors, and enforce HTTPS-only for production external MCP connections.
  2. `samExternalMcpClient.ts` enforces a **streaming byte cap** (aborting before buffering >1 MB) rather than post-`response.text()`.
  3. **For self-hosted/Docker:** Route external MCP egress through a small pinned-connect outbound Node/Undici proxy sidecar (or reuse a shared hardened egress helper that resolves once, validates every IP incl. NAT64/IPv6, and connects directly to the validated IP while preserving TLS SNI/`Host` — no permanent extra service created in Phase 0).
  4. **For Cloudflare Workers:** Require HTTPS-only + explicit public-domain allowlist/owner-confirmed endpoint + `redirect: "error"`/`"manual"` + fail-closed DoH check (and optionally route through the controlled egress gateway if strict tenant isolation requires uniform IP-pinned egress).
