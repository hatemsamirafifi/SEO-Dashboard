# SAM External MCP & WordPress Integration — Phase 1 Protocol Verification

**Date:** 2027-01-01  
**Primary Modules:** `src/server/features/sam/mcp/samExternalMcpClient.ts`, `src/server/features/sam/mcp/samExternalMcpSchemaValidator.ts`  
**SDK:** `@modelcontextprotocol/sdk` (`Client`, `StreamableHTTPClientTransport`) + `@modelcontextprotocol/sdk/validation/cfworker`

---

## 1. Protocol Conformance Matrix (`P1-T02`)

| Protocol Capability                             | Implementation                                                                                                                                                                                                                                                                               | Verified By                                                              |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| MCP `initialize` & protocol version negotiation | SDK `Client.connect(StreamableHTTPClientTransport)`                                                                                                                                                                                                                                          | `samExternalMcpClient.test.ts` + live WP Sites A & B                     |
| `notifications/initialized`                     | Handled by SDK transport                                                                                                                                                                                                                                                                     | `samExternalMcpClient.test.ts` + live WP Sites A & B                     |
| Capability negotiation                          | SDK client negotiates capabilities; ignores unsupported optional servers                                                                                                                                                                                                                     | `samExternalMcpClient.test.ts`                                           |
| Streamable HTTP (JSON responses)                | Supported via guarded `createExternalMcpFetch`                                                                                                                                                                                                                                               | `samExternalMcpClient.test.ts` + live WP Sites A & B                     |
| Streamable HTTP (bounded POST SSE responses)    | Supported with streaming byte cap & abort propagation                                                                                                                                                                                                                                        | `samExternalMcpClient.test.ts` (`samMcpPhase0Protocol.test.ts`)          |
| Legacy standalone GET SSE / STDIO               | Intentionally out of scope in Phase 1                                                                                                                                                                                                                                                        | Confirmed by scope & unit tests                                          |
| Session ID lifecycle & reinitialization         | Captures session ID; retries expired session (`404` w/ prior sessionId) **once** only when no write dispatched and not a `persistedRead`                                                                                                                                                     | `samExternalMcpClient.test.ts`                                           |
| Unique request IDs & envelope validation        | SDK JSON-RPC IDs + `ListToolsResultSchema` / `CallToolResultSchema`                                                                                                                                                                                                                          | `samExternalMcpClient.test.ts`                                           |
| Paginated tool discovery                        | Enforces `MAX_DISCOVERY_PAGES = 20` and `MAX_DISCOVERED_TOOLS = 250`; rejects overflow without overwriting last good snapshot                                                                                                                                                                | `SamExternalMcpDiscoveryService.test.ts`                                 |
| Cancellation & abort propagation                | Propagates caller `AbortSignal` + connection `maxTimeoutMs` via `withExternalMcpAbort`                                                                                                                                                                                                       | `SamExternalMcpExecutionService.test.ts`                                 |
| Typed transport failures                        | Normalizes errors to `externalMcpErrorCodeSchema` (`EGRESS_BLOCKED`, `AUTHENTICATION_FAILED`, `PERMISSION_DENIED`, `PROTOCOL_ERROR`, `TOOL_DISCOVERY_FAILED`, `TOOL_TIMEOUT`, `INVALID_TOOL_SCHEMA`, `INVALID_TOOL_INPUT`, `SERVER_UNAVAILABLE`, `CONNECTION_FAILED`, `EXECUTION_UNCERTAIN`) | `samExternalMcpClient.test.ts`, `SamExternalMcpExecutionService.test.ts` |
| Result-level `isError: true`                    | Treated strictly as failure (`PROTOCOL_ERROR`, audit status `"error"`), never `"ok"`                                                                                                                                                                                                         | `SamExternalMcpExecutionService.test.ts`                                 |
| Connection health & diagnostics                 | `probeExternalMcpConnection` returns `{ status, errorCode, toolCount, durationMs }` without leaking secrets                                                                                                                                                                                  | `SamExternalMcpService.ts` + `samExternalMcpClient.test.ts`              |

---

## 2. Dynamic JSON Schema Validation (`P1-T03`)

- **Chosen validator:** `@modelcontextprotocol/sdk/validation/cfworker` (`CfWorkerJsonSchemaValidator`, backed by already-installed `@cfworker/json-schema@4.1.1`).
- **Why not Ajv:** Ajv uses runtime code generation (`new Function`), violating Cloudflare Workers CSP restrictions. Verified **0 imports** of `validation/ajv` anywhere in `src/`.
- **Safeguards implemented in `samExternalMcpSchemaValidator.ts`:**
  - Strict schema size cap, nesting depth cap, node-count cap, and keyword allow/sanity checks.
  - Safe local `$ref` handling; **rejects external `$ref` URLs** (e.g. `https://bad.example/schema`).
  - Rejects non-object top-level tool `inputSchema` / `outputSchema` and malformed schemas (`INVALID_TOOL_SCHEMA`).
  - Deterministic canonical SHA-256 `computeSchemaFingerprint` for catalog versioning and grant invalidation.
  - `compileAndValidateToolInput` validates submitted tool args **before any remote network dispatch** (`INVALID_TOOL_INPUT`).
  - `compileAndValidateToolOutput` validates `structuredContent` when `outputSchema` is advertised (`PROTOCOL_ERROR`).
- **Confirmed WordPress regression:** `list-content-blocks` / `content_id` vs `post_id` mismatch is rejected client-side before dialing (`samExternalMcpSchemaValidator.test.ts`, `SamExternalMcpExecutionService.test.ts`).

---

## 3. Live WordPress Interoperability Re-Test (Phase 1)

Re-tested against the stopped/restarted disposable Phase 0 Docker stack (`compose.wp-mcp-phase0.yaml`, loopback `WP_ENVIRONMENT_TYPE=local`):

- **Site A (`http://127.0.0.1:18081` — WP `6.9.4`, `mcp-adapter 0.7.4`, `webmastery 3.2.2`, Yoast SEO `28.0`, Elementor `4.4.6`)**
- **Site B (`http://127.0.0.1:18082` — WP `6.9.4`, `mcp-adapter 0.7.4`, `webmastery 3.2.2`, Rank Math `1.0.285`)**

Observed live results:

1. **`samMcpPhase0WordPress.integration.test.ts`:** **PASS — `1/1` test (`2131ms`)** (MCP negotiation, cross-site isolation, plain-permalink routing, read-only SEO probes).
2. **Live Phase 1 SDK + Discovery + Execution probe** (`createSdkExternalMcpTransport` with test-only `allowInsecureHttpForTests: true` + `SamExternalMcpDiscoveryService` + `SamExternalMcpExecutionService`, zero production overrides; summary saved to scratch `phase1-live-wp-verification.json`, zero secrets):
   - **Site A discovered (`4` tools, `0` errors):** `mcp-adapter-discover-abilities`, `mcp-adapter-get-ability-info`, `mcp-adapter-execute-ability`, `elementor-enable-elementor-abilities`.
   - **Site B discovered (`3` tools, `0` errors):** `mcp-adapter-discover-abilities`, `mcp-adapter-get-ability-info`, `mcp-adapter-execute-ability`.
   - **Persisted Site A catalog (`SamExternalMcpDiscoveryService.refreshCatalog`):** `4` tools persisted, `warnings: {}`, **`activeGrantsAfterDiscovery: 0`** (strict default-deny).
   - **`elementor-enable-elementor-abilities`:** `isExternalMcpReadTool = false`, invocation blocked with `{ ok: false, errorCode: "PERMISSION_DENIED" }`.
   - **`mcp-adapter-execute-ability`:** `isExternalMcpReadTool = false`, invocation blocked with `{ ok: false, errorCode: "PERMISSION_DENIED" }`.
   - **Cross-site access (`scopeB` → `conn-a`):** `{ ok: false, errorCode: "PERMISSION_DENIED" }`.
   - **Raw `http://` endpoint stored in DB:** Rejected fail-closed by `resolveOriginBoundAuthHeaders` with `EGRESS_BLOCKED`.
3. Temporary credential copy removed from Phase 1 worktree; disposable Docker stack stopped cleanly (`Exited (0)`); existing `openseo-dev-app`, `openseo-sam-browser-bridge`, `openseo-sam-searxng` remained `Up (healthy)`.

---

## 4. Known Protocol Scope Limits

- Background standalone `GET` SSE notification streams and `Last-Event-ID` event resumption remain out of scope for Phase 1.
- Live public HTTPS staging endpoint and WordPress Multisite were not provisioned during Phase 1 (deferred to Phase 2 staging gate).
