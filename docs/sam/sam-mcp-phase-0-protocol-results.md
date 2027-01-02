# SAM External MCP & WordPress Integration — Phase 0 Protocol Results

**Date:** 2027-01-01  
**SDK Tested:** `@modelcontextprotocol/sdk@1.29.0` (`Client`, `StreamableHTTPClientTransport`, `WebStandardStreamableHTTPServerTransport`)  
**Suites Executed:**

- `src/server/features/sam/mcp/phase0/samMcpPhase0Protocol.test.ts` (**6/6 passed**)
- `src/server/features/sam/mcp/phase0/samMcpPhase0WordPress.integration.test.ts` (**1/1 passed** against live WordPress Site A & Site B)

---

## 1. Controlled Standards-Compliant MCP Server Results

Backed by real local Node HTTP + `WebStandardStreamableHTTPServerTransport`:

| Protocol Behavior                             | Result   | Observed Evidence                                                                                                                                            |
| --------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `initialize` request & capability negotiation | **PASS** | `client.connect(transport)` negotiated session and returned `capabilities.tools`.                                                                            |
| Protocol version negotiation                  | **PASS** | Subsequent `POST` requests sent `MCP-Protocol-Version: LATEST_PROTOCOL_VERSION`.                                                                             |
| `notifications/initialized`                   | **PASS** | Handshake completed cleanly before `tools/list` and `tools/call`.                                                                                            |
| `Mcp-Session-Id` propagation & termination    | **PASS** | Session ID returned on init, sent on every `POST`, and `transport.terminateSession()` closed the exact session on server (`closedSessions` contained `sid`). |
| `tools/list` & paginated `nextCursor` loop    | **PASS** | Returned `["page1_tool", "page2_tool"]` across 4 HTTP calls (`initialize`, `initialized`, page 1, page 2).                                                   |
| Streamable HTTP JSON responses                | **PASS** | `enableJsonResponse: true` returned `application/json` and parsed `structuredContent`.                                                                       |
| Streamable HTTP SSE responses                 | **PASS** | `enableJsonResponse: false` returned `text/event-stream` and parsed `structuredContent`.                                                                     |
| Request cancellation (`AbortSignal`)          | **PASS** | Aborting after 80 ms rejected slow tool (`2000 ms`) promptly.                                                                                                |
| Request timeout                               | **PASS** | `timeout: 100` rejected slow tool cleanly.                                                                                                                   |
| Session expiration (`404`) & reinitialization | **PASS** | Dropped session raised `StreamableHTTPError`; new client/transport negotiated a distinct session ID and succeeded.                                           |
| `401 Unauthorized` & `403 Forbidden`          | **PASS** | Missing Bearer token → `401`; wrong Bearer token → `403`.                                                                                                    |
| Malformed JSON-RPC response                   | **PASS** | `{not valid json-rpc` on `tools/call` rejected cleanly instead of returning empty success.                                                                   |
| Result-level `isError: true`                  | **PASS** | Explicit `isError: true` preserved and NOT treated as silent success.                                                                                        |
| Input schema validation                       | **PASS** | Invalid args (`query: ""`, `limit: 999`) returned `isError: true`.                                                                                           |
| Output schema / `structuredContent`           | **PASS** | Valid call returned `{ echoed: "wordpress seo", limit: 2 }` matching declared schema.                                                                        |

---

## 2. Live WordPress MCP Adapter `v0.7.4` + Webmastery `v3.2.2` Results

Tested over real loopback HTTP against:

- **Site A:** `http://127.0.0.1:18081/wp-json/mcp/mcp-adapter-default-server` (`Yoast SEO 28.0` + `Elementor 4.4.6`)
- **Site B:** `http://127.0.0.1:18082/wp-json/mcp/mcp-adapter-default-server` (`Rank Math 1.0.285`)

| Check                                      | Site A                                                                                                                                      | Site B                                                                                          | Notes                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Server info                                | `MCP Adapter Default Server` (`v1.0.0`)                                                                                                     | `MCP Adapter Default Server` (`v1.0.0`)                                                         | Exact match                                                                                 |
| Advertised capabilities                    | `tools`, `resources`, `prompts` (`listChanged: false`)                                                                                      | Same                                                                                            | No SSE subscribe                                                                            |
| `initialize` HTTP response                 | `200`, `application/json; charset=UTF-8`, `Mcp-Session-Id` set                                                                              | `200`, `application/json; charset=UTF-8`, `Mcp-Session-Id` set                                  | SDK `1.29.0` interoperates natively                                                         |
| `notifications/initialized`                | `202`                                                                                                                                       | `202`                                                                                           | Standard compliant                                                                          |
| `GET` SSE listener probe                   | `405`                                                                                                                                       | `405`                                                                                           | Adapter `v0.7.4` does not yet provide standalone GET SSE stream                             |
| `POST` `tools/list` / `tools/call`         | `200`, `application/json; charset=UTF-8`                                                                                                    | `200`, `application/json; charset=UTF-8`                                                        | Valid JSON-RPC responses                                                                    |
| Plain-permalink `?rest_route=`             | **PASS** (identical tool catalog)                                                                                                           | Not re-probed (same Adapter build)                                                              | Essential for sites without pretty permalinks                                               |
| Cross-site auth isolation                  | Site A credentials **rejected** on Site B                                                                                                   | —                                                                                               | Verified live                                                                               |
| Overlapping post ID isolation              | Returned `Site A` titles only                                                                                                               | Returned `Site B` titles only                                                                   | Distinct content per site                                                                   |
| Top-level MCP wrapper tools                | `mcp-adapter-discover-abilities`, `mcp-adapter-get-ability-info`, `mcp-adapter-execute-ability`, **`elementor-enable-elementor-abilities`** | `mcp-adapter-discover-abilities`, `mcp-adapter-get-ability-info`, `mcp-adapter-execute-ability` | **Critical finding:** Elementor `4.4.6` injects its own top-level MCP tool automatically!   |
| Abilities returned by `discover-abilities` | **101** (`99` Webmastery + `2` Yoast: `yoast-seo/get-seo-scores`, `yoast-seo/get-readability-scores`)                                       | Webmastery set                                                                                  | All 101 were visible even to `sam_seo_reader` — authorization is enforced at execution time |

### Observed Gap in Existing Production `samExternalMcpClient.ts`

The existing hand-rolled `jsonRpcPost` transport in `src/server/features/sam/mcp/samExternalMcpClient.ts` does **not** perform `initialize`, `notifications/initialized`, `Mcp-Session-Id` tracking, `MCP-Protocol-Version` headers, `nextCursor` pagination, SSE parsing, or `isError` checking — it cannot interoperate cleanly with `WordPress/mcp-adapter v0.7.4`. Phase 1 must replace that transport layer with `@modelcontextprotocol/sdk`'s `StreamableHTTPClientTransport` (kept behind the approved egress boundary).
