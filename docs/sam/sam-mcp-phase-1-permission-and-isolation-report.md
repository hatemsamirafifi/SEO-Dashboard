# SAM External MCP & WordPress Integration — Phase 1 Permission & Isolation Report

**Date:** 2027-01-01  
**Primary Modules:** `SamExternalMcpRepository.ts`, `samExternalMcpCrypto.ts`, `SamExternalMcpDiscoveryService.ts`, `samExternalMcpReadPolicy.ts`, `SamExternalMcpExecutionService.ts`, `SamChatAgent.ts`, `samCapabilityRegistry.ts`, `samToolSelection.ts`, `samCapabilities.ts`

---

## 1. Scope & Multi-Tenant Isolation

- **Database invariant:** Every row in `sam_mcp_connections` belongs strictly to one `organization_id` AND (`project_id` XOR `owner_user_id`). Both-null and both-set rows fail `sam_mcp_connections_scope_check`.
- **Server-side authorization (`SamExternalMcpRepository.assertAuthorizedScope`):**
  - Standalone scope: rejects if `ownerUserId !== actorUserId`.
  - Membership check: requires active `member` row for `(organizationId, actorUserId)`.
  - Project scope: requires non-archived `projects` row matching `(projectId, organizationId)`.
  - Quarantine management (`assertCanManageQuarantine`): requires `owner` or `admin` role in `organizationId`.
- **Zero implicit org-wide exposure:** Connections are never shared across projects or between standalone owners and projects.
- **UI & Server Function enforcement:** `src/serverFunctions/samCapabilities.ts` delegates every operation through `requireAuthenticatedContext` + `samExternalMcpCapabilitiesHandler.ts` (never trusting client-supplied org/owner IDs).

---

## 2. Credential & Authentication Security (`P1-T06`)

- **Domain-separated encryption key:** `resolveKey()` derives `:sam-mcp-credentials-v1` from `SAM_MCP_CREDENTIALS_ENCRYPTION_KEY ?? AI_CREDENTIALS_ENCRYPTION_KEY ?? BETTER_AUTH_SECRET` and computes a versioned `keyId` (`v1:<sha256-prefix>`). Missing key throws `AUTHENTICATION_FAILED` immediately.
- **Supported auth schemes:** `none`, `bearer`, `api_key_header` (strict header-name allowlist blocking `authorization`, `host`, `cookie`, `proxy-*`, `sec-*`, `cf-*`, `mcp-*`, `x-forwarded-*`, etc.), and `basic_app_password` (WordPress Application Passwords).
- **Origin-bound header resolution (`resolveOriginBoundAuthHeaders`):**
  - Verifies `url.origin === expectedOrigin`, `url.protocol === "https:"`, and no embedded username/password (`EGRESS_BLOCKED` otherwise).
  - Fails closed (`AUTHENTICATION_FAILED`) on missing credential, revoked credential (`revokedAt !== null`), `keyId` mismatch, decryption error, or auth-kind/header mismatch. **Zero unauthenticated fallback.**
- **Zero secret leakage:** `redactExternalMcpSecrets` + `sanitizeOutboundAiValue` strip Bearer/Basic tokens, key/password/token fields, URL userinfo, and known request secrets (plus optional PII patterns). Public DTOs (`ExternalMcpPublicConnection`, `ExternalMcpPublicLegacyEntry`, `ExternalMcpPublicActivity`) omit ciphertext and secret values completely.

---

## 3. Default-Deny Tool Discovery & Wrapper Protection (`P1-T07`)

- **Explicit-only discovery:** `SamExternalMcpDiscoveryService.refreshCatalog` runs only on explicit user/admin test or refresh actions — never inside ordinary SAM chat/research turns.
- **Default-deny grants:** Newly discovered tools start with **zero** active grants. Tools must pass `isExternalMcpReadTool(tool)` AND receive an explicit `allow_read` grant bound to the exact `schemaFingerprint`.
- **Schema change & revocation:** Changing a tool's `schemaFingerprint` invalidates prior active grants automatically. Revoked or retired tools are excluded immediately from turn toolsets and rejected at dispatch.
- **Prompt-injection mitigation:** Remote descriptions are normalized (`NFKC`), stripped of override directives (`ignore previous instructions`, etc.), length-capped, and prefixed with `[External MCP · untrusted tool output]`. Returned payloads are framed as `external_untrusted` evidence.
- **Elementor injection regression:** Reproduces Phase 0's Site A finding (`elementor-enable-elementor-abilities`) in both unit tests (`SamExternalMcpDiscoveryService.test.ts`, `samCapabilitiesServerFunctions.test.ts`) and live Site A verification. Tool is persisted ungranted, `isReadEligible = false`, denied in UI/API grant requests, and rejected with `PERMISSION_DENIED` on direct invocation.
- **Generic dispatch wrapper protection (`samExternalMcpReadPolicy.ts`):**
  - `isExternalMcpDispatchWrapper` flags `execute`, `invoke`, `dispatch`, `call`, `run`, `proxy`, `batch`, `rpc`, `eval`, `query`, `sql`, etc.
  - `evaluateNestedDispatchPolicy` rejects prototype-polluting keys (`__proto__`, `constructor`, `prototype`), nested selector keys, and any wrapper call lacking an explicit `ExternalMcpNestedDispatchContract` matching an allowlisted read selector + strict schema validation.
  - `mcp-adapter-execute-ability` is never exposed directly to the LLM.

---

## 4. Unified Non-Bypassable Execution Gateway (`P1-T08`)

`SamExternalMcpExecutionService.invoke()` enforces a single 13-step read-only pipeline across **all 6 entry points**:
`chat_project`, `chat_standalone`, `skill`, `workflow`, `direct_api`, and `resumed_session`.

1. Runtime egress flag check (`EGRESS_BLOCKED` before DB/network if disabled).
2. Actor + org + XOR scope authorization + active/non-disabled/`analysis_only` check.
3. Non-retired tool + current `catalogVersion` check.
4. `isExternalMcpReadTool` / reviewed contract + `evaluateNestedDispatchPolicy` (writes/admins/unknown logged as `write_blocked` and rejected with `PERMISSION_DENIED`).
5. Active `allow_read` grant matching exact `schemaFingerprint`.
6. Independent JSON Schema input validation (`INVALID_TOOL_INPUT` before network).
7. Per-connection concurrency cap (`2`), caller `AbortSignal`, and `maxTimeoutMs`.
8. Fail-closed origin-bound credential resolution.
9. Atomic pre-dispatch `recordOperation` with `dispatchGuard` (`status: "executing"`, SHA-256 `argument_hash` — zero raw args).
10. Transport call with at most 1 retry strictly for transient read `SERVER_UNAVAILABLE` after re-checking authorization/grant; zero retries for `401`/`403`/`INVALID_TOOL_INPUT`/`EGRESS_BLOCKED`.
11. `outputSchema` validation on `structuredContent` and strict `isError: true` → failure handling.
12. Untrusted framing + secret/PII redaction (`redactExternalMcpSecrets` + `sanitizeOutboundAiValue`).
13. Atomic `finishOperation` receipt + metadata-only `execution_finished` event + `getSamTraceBus()` emission.

Legacy `discoverAndAdaptExternalMcpTools` refuses to return executable tools outside `NODE_ENV === "test"` with injected transport.

---

## 5. Lifecycle Instrumentation & Empty-Allowlist Fixes

- **Pre-wrap merge (`SamChatAgent.ts` + `registerSamTurnTools`):** External tools are merged into `tools` **before** `this.wrapSamToolsWithLifecycle(tools, this.turnLifecycle, externalNames)`. Telemetry tracks native OpenSEO MCP (`toolsMcp`) and external MCP (`toolsExternalMcp`) separately in `samGenerationModel.ts` and `samTurnTelemetry.ts`.
- **Empty-allowlist invariant (`samCapabilityRegistry.ts` & `samToolSelection.ts`):** `allowedSkillTools: undefined` applies no skill restriction; `allowedSkillTools: []` strictly returns **`[]`** (zero tools — never falls back to unrestricted access).
- **Graceful degradation:** If external MCP is disabled, unreachable, or throws during `prepareSam3TurnBootstrap`, `externalMcpUnavailable` is flagged and normal SAM SEO research (`DataRouter`, `SearXNG`, cached keywords, browser bridge) continues uninterrupted.
