# SAM External MCP & WordPress Integration — Phase 1 Network Security Report

**Date:** 2027-01-01  
**Primary Modules:** `src/server/lib/audit/url-policy.ts`, `src/server/features/sam/mcp/samExternalMcpEgress.ts`  
**Default Runtime Posture:** `SAM_EXTERNAL_MCP_ENABLED = false` (`mode: "disabled"`)

---

## 1. Phase 0 Findings Resolved in `url-policy.ts`

All three verified Phase 0 bugs in the shared outbound URL policy were fixed and locked with regression tests (`src/server/lib/audit/url-policy.test.ts` and `src/server/features/sam/mcp/phase0/samMcpPhase0NetworkSecurity.test.ts`):

| Phase 0 Defect                                                    | Phase 1 Fix                                                                                                                                                                                                          | Status             |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| **NAT64 `64:ff9b::/96` allowed**                                  | Blocks NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`), IPv4-mapped IPv6 (`::ffff:0:0/96`), IPv4-compatible/6to4/Teredo, loopback, RFC1918, link-local, CGNAT, multicast, reserved, and unspecified IPv4/IPv6 ranges.       | **FIXED & TESTED** |
| **`file:///etc/passwd` rewritten to `https://file///etc/passwd`** | Rejects any non-`http:`/`https:` scheme **before** URL normalization with `VALIDATION_ERROR`. Rejects embedded credentials (`user:pass@`), percent-encoded/whitespace/backslash authorities, and control characters. | **FIXED & TESTED** |
| **DoH / DNS failures failing open**                               | `validateExternalMcpEndpointUrl` passes `failClosedOnDnsError: true` and strictly requires `https:`. Any DNS/DoH lookup error or empty/non-public answer throws and fails closed (`EGRESS_BLOCKED`).                 | **FIXED & TESTED** |

Existing non-MCP callers of `normalizeAndValidateStartUrl` remain compatible while benefiting from the NAT64/IPv6 special-range and pre-normalization scheme fixes.

---

## 2. Guarded Outbound Fetch (`samExternalMcpEgress.ts`)

`createExternalMcpFetch` enforces:

1. **Explicit egress mode gating:** `resolveExternalMcpEgressPolicy` only enables outbound MCP when `SAM_EXTERNAL_MCP_ENABLED` is `true`/`"true"` **AND** `SAM_EXTERNAL_MCP_EGRESS_MODE` is explicitly `"pinned_gateway"` or `"workers_platform_https_only"`. Otherwise it resolves `{ enabled: false, mode: "disabled" }` and blocks before touching DB or network.
2. **HTTPS-only & origin binding:** Production requests reject `http:` endpoints unconditionally (`allowInsecureHttpForTests` is restricted to `NODE_ENV === "test"`). Cross-origin targets and embedded userinfo are rejected before headers are attached.
3. **Host header sanitization:** Strips caller-supplied `host` header before dialing.
4. **Redirect blocking:** Fails closed on `response.redirected` or any `3xx` status (`REDIRECT_BLOCKED`), preventing redirect-based SSRF and cross-origin credential forwarding.
5. **Bounded response streaming:** `boundedResponse` streams chunks through `ReadableStreamDefaultReader` with abort checks and cancels immediately if `byteLength` exceeds `maxResponseBytes` (`RESPONSE_TOO_LARGE`).
6. **Timeout & caller cancellation:** `withExternalMcpAbort` propagates `AbortSignal` across DNS validation, fetch dialing, and response body streaming (`REQUEST_TIMEOUT`).
7. **TLS error classification:** Maps `ERR_TLS_*`, `ERR_SSL_*`, `ERR_OSSL_*`, `CERT_*`, `SELF_SIGNED_CERT_IN_CHAIN`, `DEPTH_ZERO_SELF_SIGNED_CERT`, `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, and `UNABLE_TO_GET_ISSUER_CERT` to explicit `TLS_ERROR` without disabling certificate verification.
8. **Double-check DNS validation:** Re-validates the endpoint immediately before dialing in addition to creation/update time validation.

---

## 3. Runtime Connect-Time Egress Feasibility Analysis

Preflight DNS validation alone **cannot eliminate DNS rebinding** in JavaScript `fetch()` runtimes because the runtime performs a second DNS lookup when opening the TCP socket.

| Runtime Target                       | Can JS Pin TCP Socket IP?                                       | Edge / Platform Protection                                                                                                                                             | Honest Phase 1 Posture                                                                                                       |
| ------------------------------------ | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **Cloudflare Workers (hosted prod)** | No (`fetch()` API does not expose custom socket `lookup`)       | Platform blocks private/loopback/link-local egress at the edge; note `global_fetch_strictly_public` only affects same-zone Worker routing, not arbitrary IP rebinding. | Supported **only** if explicitly opted into `workers_platform_https_only` after deployment review. Default stays `disabled`. |
| **Local Wrangler / `workerd`**       | No                                                              | Loopback/RFC1918 reachable on developer host.                                                                                                                          | **Disabled by default**; requires trusted `gatewayFetch`.                                                                    |
| **Self-hosted Docker (Node / VPS)**  | Node `undici` / `https` can pin sockets, or use an egress proxy | No Cloudflare edge firewall. Docker bridge can reach private subnets and cloud metadata (`169.254.169.254`) unless blocked.                                            | **Disabled by default**; requires an approved pinned outbound egress gateway.                                                |

### Recommended Smallest Safe Solution (Pending Separate Approval)

- Do **NOT** expand the Chromium browser bridge into an authenticated general proxy.
- When ready for production enablement on self-hosted/multi-runtime deployments, approve a minimal dedicated **egress proxy / sidecar** (or Node connect-time pinned dispatcher where running directly on Node) that:
  1. Resolves DNS once, rejects any non-public IP (IPv4 + IPv6 + NAT64 + IPv4-mapped), and dials the pinned IP while preserving SNI and TLS certificate verification for the original hostname.
  2. Rejects all redirects and non-443/non-HTTPS egress by default (allowlisting ports only via explicit policy).
  3. Enforces response byte caps and timeouts at the socket boundary.
- Until that boundary is approved and deployed, **`SAM_EXTERNAL_MCP_ENABLED` MUST remain `false`**, which is why the Phase 1 acceptance verdict is **`CONDITIONAL PASS — SPECIFIC PREREQUISITES REQUIRED`**.
