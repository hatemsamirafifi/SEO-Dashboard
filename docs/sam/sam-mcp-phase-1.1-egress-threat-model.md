# SAM Outbound MCP Egress Gateway — Threat Model (Phase 1.1)

**Date:** 2027-01-01  
**Service:** `sam-mcp-gateway` (`openseo-sam-mcp-gateway`, `docker/sam-mcp-gateway/`)  
**Compose Overlay:** `compose.mcp-gateway.yaml`  
**Default Posture:** `SAM_EXTERNAL_MCP_ENABLED = false` (`mode: "disabled"`)

---

## 1. Protected Assets

1. **Outbound credentials:** WordPress Application Passwords, Bearer tokens, and custom API keys stored encrypted in `sam_mcp_credentials`.
2. **Gateway authentication secret:** `SAM_MCP_GATEWAY_TOKEN`.
3. **Internal network & services:** `openseo-dev-app`, `openseo-sam-browser-bridge`, `openseo-sam-searxng`, `openseo-scheduler`, host loopback, RFC1918 subnets, and cloud instance metadata (`169.254.169.254`, `fd00:ec2::254`).
4. **Application availability:** CPU, memory, open sockets, and bounded response/SSE buffers.
5. **Audit integrity:** Metadata-only logs with zero credential or payload exposure.

---

## 2. Trust Boundaries & Network Topology

```text
openseo-dev-app (OpenSEO + SAM + MCP SDK Client)
      │  POST /v1/mcp/forward
      │  Authorization: Bearer <SAM_MCP_GATEWAY_TOKEN>
      │  x-openseo-caller: openseo-app
      ▼
  [ sam_mcp_ipc — internal: true, no external routing ]
      ▼
openseo-sam-mcp-gateway (node:22-alpine, non-root, read_only, cap_drop: ALL, no host port)
      │  1. Validate HTTPS URL + origin + custom header
      │  2. Resolve DNS once; reject if ANY address is non-public
      │  3. Pin single vetted IP via custom lookup; agent: false
      │  4. Preserve Host + TLS SNI + cert verification (rejectUnauthorized: true)
      │  5. Verify socket.remoteAddress before sending payload
      │  6. Block 3xx redirects; cap req/res/SSE bytes & timeouts
      ▼
  [ sam_mcp_egress — outbound public HTTPS only ]
      ▼
External Authorized HTTPS MCP Server (Streamable HTTP JSON / bounded SSE)
```

- **No public host ports:** The gateway is reachable only from `sam_mcp_ipc`.
- **No browser bridge reuse:** `openseo-sam-browser-bridge` remains isolated strictly for unauthenticated public page rendering (`web_browse`).
- **No arbitrary proxying:** `CONNECT` tunnels, proxy-form request targets (`http://...`, `https://...`), filesystem access, browser automation, and command execution are absent and rejected.

---

## 3. Threat & Mitigation Matrix

| Threat                                              | Mitigation Enforced by Gateway                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **DNS rebinding / TOCTOU**                          | `resolveAndValidateTarget()` resolves DNS once (`{ all: true, verbatim: true }`). If any returned IP is blocked, the request fails closed. The single vetted IP is pinned via custom `https.request` `lookup` callback with `agent: false` (no cross-origin keep-alive reuse). Post-connect `connect`/`secureConnect` hook re-verifies `socket.remoteAddress` and destroys the socket immediately if blocked.                                                                                                                                                                                                                                                                                  |
| **SSRF (IPv4/IPv6/special ranges)**                 | Blocks IPv4 `0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `>=224.0.0.0`. Blocks IPv6 `::`, `::1`, `::/96`, IPv4-mapped `::ffff:0:0/96` (embedded IPv4 checked), NAT64 `64:ff9b::/96` and `64:ff9b:1::/48` (unconditionally blocked), 6to4 `2002::/16`, Teredo `2001::/32`, documentation `2001:db8::/32`, ULA `fc00::/7`, link-local `fe80::/10`, site-local `fec0::/10`, multicast `ff00::/8`. Blocks internal Docker hostnames, `.localhost`/`.local`/`.localdomain`/`.internal`/`.home.arpa`, single-label hosts, mixed public+private DNS answers, and DNS errors/empty results. |
| **Scheme / authority smuggling**                    | Strictly requires `https:` (never silently rewrites bare hostnames or invalid schemes to `https:`). Rejects `http:`, `file:`, `ftp:`, embedded `user:pass@`, `%`/`\`/whitespace in authority, and control characters. (`allowInsecureHttpForTests` is programmatic DI only, never read from env.)                                                                                                                                                                                                                                                                                                                                                                                              |
| **Redirects & cross-origin credential leakage**     | Enforces `expectedOrigin === targetUrl.origin`. Never follows `3xx` upstream responses — immediately discards body and returns `502 REDIRECT_BLOCKED` with `location` stripped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **TLS MITM / hostname mismatch**                    | Sets `servername: url.hostname`, `rejectUnauthorized: true`, and `host: url.host` while dialing the pinned IP. Invalid/self-signed/mismatched certs fail closed with `502 TLS_ERROR`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Header smuggling / caller spoofing**              | Strict request header allowlist (`accept`, `content-type`, `mcp-session-id`, `mcp-protocol-version`, `last-event-id`, `authorization`, plus one validated non-forbidden custom API key header). Rejects CR/LF/NUL. Strips `location` and `set-cookie` on responses.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Unauthorized gateway access**                     | Requires `Authorization: Bearer <SAM_MCP_GATEWAY_TOKEN>` checked via SHA-256 + `crypto.timingSafeEqual` (fails closed `503` if token unset) AND `x-openseo-caller` allowlist (`SAM_MCP_GATEWAY_ALLOWED_CALLERS`, default `openseo-app`).                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Arbitrary HTTP proxy / CONNECT abuse**            | `server.on("connect")` writes `405` and destroys socket. Proxy-form request URLs return `400`. Unknown routes return `404`/`405`. Forward methods restricted to `POST`, `GET`, `DELETE`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Resource exhaustion / slowloris / unbounded SSE** | Request body cap `256 KiB` (envelope `512 KiB`), response/SSE cap default `1 MiB` (clamped max `2 MiB`), connect timeout `10s`, idle chunk timeout `15s`, total timeout default `30s` (clamped `[100ms, 120s]`), global concurrency cap `16`, per-origin cap `4`, client disconnect aborts upstream socket immediately. Docker limits: `cpus: 0.5`, `mem_limit: 256m`, `pids_limit: 64`, `read_only: true`, `tmpfs /tmp:32m`.                                                                                                                                                                                                                                                                  |
| **Secret leakage in logs**                          | `logGatewayEvent` emits strictly `{ ts, event, method, origin, status, code, durationMs, bytes, caller }`. Never logs `authorization`, custom API keys, query strings, paths, or payloads.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Gateway outage bypass**                           | OpenSEO client fails closed (`EGRESS_BLOCKED` / `SERVER_UNAVAILABLE`). Zero direct-network fallback to `globalThis.fetch` when `mode === "pinned_gateway"`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

---

## 4. Deployment-Specific Runtime Egress Policies

| Runtime Environment            | Allowed Policy                                    | Enforcement Mechanism                                                                                                                                                                  | Default State                                 |
| ------------------------------ | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| **Self-hosted Docker**         | `pinned_gateway` ONLY                             | Mandatory `openseo-sam-mcp-gateway` over internal `sam_mcp_ipc`. `workers_platform_https_only` is **rejected** on Node.                                                                | `SAM_EXTERNAL_MCP_ENABLED=false` (`disabled`) |
| **Local Wrangler / `workerd`** | `pinned_gateway` ONLY                             | `workers_platform_https_only` is **rejected** when `AUTH_MODE=local_noauth` or `NODE_ENV=development` (host loopback/LAN reachable).                                                   | `SAM_EXTERNAL_MCP_ENABLED=false` (`disabled`) |
| **Hosted Cloudflare Workers**  | `workers_platform_https_only` OR `pinned_gateway` | Relies on Cloudflare Workers edge network firewall blocking private/loopback egress (only enabled when `navigator.userAgent === "Cloudflare-Workers"` AND hosted non-local auth mode). | `SAM_EXTERNAL_MCP_ENABLED=false` (`disabled`) |

---

## 5. Non-Goals (Phase 1.1)

- No expansion of `openseo-sam-browser-bridge` into an authenticated proxy.
- No production external MCP enablement (`SAM_EXTERNAL_MCP_ENABLED` remains `false`).
- No WordPress Companion Plugin implementation (deferred to Phase 2).
- No autonomous write or publishing modes.
