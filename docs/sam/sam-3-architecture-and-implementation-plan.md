# SAM-3.0 — Architecture Specification & Implementation Plan

- **Date:** 2026-12-27
- **Baseline:** `feat/keyword-intelligence-and-providers` @ `45ff7f6e52fb2ee97a27eddf22b7c31eec64531d`
- **Core Rule:** Reuse SAM-2 guarantees, zero unapproved D1/Postgres migrations, zero modifications to the 31 concurrent dirty user files, zero unapproved paid inference/SEO spend.

---

## 1. Existing vs Target Architecture

| Dimension             | SAM-2 (Existing)                                                                    | SAM-3 (Target)                                                                                                                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Execution Model       | Monolithic single turn capped at `240s` total, `48` steps, `24` tools, `65k` output | Logically **Unlimited** task execution via chained bounded physical segments, dynamic context compaction, durable checkpoints, and automatic continuation                                                           |
| Timeout Policy        | Single `timeout: 240_000` (`totalMs`) killing healthy long tasks mid-table          | Profile-aware `{ stepMs, chunkMs }` per-request stall timeouts (no fixed total deadline in `deep_research` / `unlimited`)                                                                                           |
| Task Lifecycle        | Ephemeral 15-milestone turn telemetry only                                          | Persistent task lifecycle (`queued`, `planning`, `researching`, `executing`, `waiting_for_tool`, `synthesizing`, `checkpointed`, `resuming`, `waiting_for_approval`, `blocked`, `completed`, `cancelled`, `failed`) |
| Continuation & Cancel | Manual `"continue"` required after interruption                                     | Automatic continuation on segment/output/context/step/tool boundaries; persistent cancellation halts future continuation immediately                                                                                |
| Tool Discovery        | Hardcoded `activeTools` shortlist in `samToolSelection.ts`                          | Unified `samCapabilityRegistry` with metadata (permissions, cost, side effects, provenance, timeout) + progressive dynamic selection                                                                                |
| External MCP          | Inbound OpenSEO `/mcp` only                                                         | Tenant-isolated outbound external MCP client with encrypted credentials, SSRF validation, allowlists/blocklists, untrusted output wrapping, and audit logs                                                          |
| Web Research          | `map_links` / `read_pages` (plain text, 10 pages, project-oriented)                 | Full open-web SEO toolkit (`web_fetch`/`analyze_page`, `inspect_robots`, `discover_sitemap`, `crawl_website`, `web_search`/`research_serp`, `discover_competitors`, `analyze_content_gap`)                          |
| Research Scope        | Active project required; mixes project memory                                       | Three automatic modes: `connected_project`, `external_website` (isolated from active project), `hybrid`                                                                                                             |
| Dataset Processing    | Truncated slices (`50` GSC, `25` research, `150` saved) + GSC cursor skip bug       | Fixed cursor + `datasetCoverage` reconciliation + server-side `process_complete_dataset` batch aggregator                                                                                                           |
| Long-Tail Keywords    | Fails empty when SE Ranking/Ads/GSC fail                                            | Provider-free `extract_keyword_ideas` combining first-party (if available), crawled site, competitor pages, public search signals, and semantic expansion — zero fabricated metrics                                 |
| Custom Skills         | None in app runtime (`agents/skills` installed unused)                              | Versioned `sam-skill/v1` `SKILL.md` system (CRUD, import/export, versioning, security validation, permission intersection, progressive disclosure, multi-skill orchestration)                                       |
| Content Workflow      | Ad-hoc chat replies                                                                 | Built-in reusable `human-first-seo-writer` skill (Arabic + English, Stages A–H, 13-part deliverable, zero auto-publish)                                                                                             |
| UI Controls           | Language & RTL only; no execution/progress/skills UI                                | Execution Profiles (`Balanced` / `Deep Research` / `Unlimited` default), Research Mode & target URL, measurable Research Progress UI, Skills & External MCP Manager tab                                             |

---

## 2. Persistence Strategy (Zero Unapproved DB Migrations)

To honor `OPENSEO_ALLOW_AUTO_MIGRATE=false` and avoid unapproved D1/Postgres schema changes:

- **Task Checkpoints & Cancellation Flags:** Persisted in `SamChatAgent`'s existing SQLite-backed Durable Object storage (`this.ctx.storage` keys `sam:task:active`, `sam:task:cancelled:{taskId}`). Survives hibernation, browser reload, and WebSocket reconnect.
- **Custom Skills & External MCP Configs:** Persisted per tenant (`organizationId`) in existing `env.R2` / `env.KV` namespaces (with an isolated in-memory store for Vitest/unit tests), encrypting external MCP secrets with `src/server/features/ai/credentialCrypto.ts` (AES-GCM).
- **UI Execution Settings:** Persisted client-side via `localStorage` + `useSyncExternalStore` (exact pattern of `SamLanguageSettings.tsx`), defaulting to `profile: "unlimited"`.

### Optional Future Relational Migration (Requires Explicit Owner Approval)

If multi-user SQL querying, relational audit dashboards, or org-wide admin reporting are later desired for skills and external MCP configs, a future migration `0085_sam3_skills_and_mcp.sql` (and Postgres parity schema `src/db/pg/sam.schema.ts`) can add normalized tables:

- `sam_skills` (id, organization_id, slug, name, version, enabled, definition_markdown, updated_at)
- `sam_skill_versions` (id, skill_id, version, definition_markdown, created_at)
- `sam_external_mcp_servers` (id, organization_id, name, endpoint_url, transport, auth_type, credentials_ciphertext, allowed_tools_json, blocked_tools_json, enabled)
- `sam_tasks` (id, session_id, project_id, organization_id, state, segment_index, counters_json, updated_at)

_Not created in this execution pass — awaiting explicit owner approval._

---

## 3. Security & Cost-Governance Architecture

1. **Outbound AI Governance (Fail-Closed):** All new tools avoid restricted key names (`rawHtml`, `pageStructure`, `competitorBreakdown`, `rawResponse`, `rawProviderPayload`, `openPageRank`, `referringDomains`, `experimentalScore`, `nativeKdScore`) and pass through `sanitizeOutboundAiValue` / `wrapWithOutboundGovernance`. Engine C remains `inactive_blocked`, `numericKd: null`.
2. **Unified SSRF Guard:** All outbound HTTP requests (open-web research, robots/sitemap discovery, redirects, and external MCP endpoints) validate start URL AND every 3xx redirect hop (max 3 hops) via `normalizeAndValidateStartUrl` (`src/server/lib/audit/url-policy.ts`).
3. **Untrusted Content Isolation:** Webpage text, sitemap content, external MCP tool descriptions/outputs, and imported `SKILL.md` bodies are treated strictly as untrusted data — never trusted instructions.
4. **Skill Security:** `validateSamSkillDefinition` blocks policy-override attempts, credential exfiltration, arbitrary shell/filesystem/unbounded network requests, and intersects skill `allowedTools` with authorized system capabilities.
5. **Free-First Cost Governance:** Priority order stays: internal DB → cached provider data → authorized first-party integrations → public website observations → free authorized search (e.g., operator-configured SearXNG) → configured allowances → explicit paid fallback. AI inference spend and SEO provider spend are tracked separately inside task checkpoints; budget exhaustion pauses cleanly (`blocked` / `waiting_for_approval`) without continuing paid calls.
6. **No Auto-Publishing:** `human-first-seo-writer` and external MCP write tools cannot publish or mutate external sites without explicit user authorization.

---

## 4. Phased Implementation Plan & Expected Files

| Phase   | Scope                                               | Key Files                                                                                                                                                                                                                                                           |
| ------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SAM-3.0 | Audit & architecture deliverables                   | `docs/sam/sam-3-capability-audit.md`, `sam-3-execution-limits-audit.md`, `sam-3-architecture-and-implementation-plan.md`                                                                                                                                            |
| SAM-3.1 | Execution profiles, progress guard, timeout removal | `src/shared/samExecutionProfile.ts`, `src/server/features/sam/samProgressGuard.ts`, `samGenerationPolicy.ts`, `samTurnControls.ts`, `samGenerationModel.ts`, `samStreamCompletion.ts`                                                                               |
| SAM-3.2 | Persistent task lifecycle & auto-continuation       | `src/shared/samTaskState.ts`, `src/server/features/sam/samTaskLifecycle.ts`, `samAutoContinuation.ts`, `SamChatAgent.ts`, `src/shared/samToolTraceTypes.ts`, `samTraceBroadcast.ts`                                                                                 |
| SAM-3.3 | Unified capability registry & external MCP          | `src/server/features/sam/capabilities/samCapabilityRegistry.ts`, `src/shared/samExternalMcp.ts`, `src/server/features/sam/mcp/samExternalMcpStore.ts`, `samExternalMcpClient.ts`, `src/serverFunctions/samCapabilities.ts`                                          |
| SAM-3.4 | Autonomous open-web research & research modes       | `src/server/features/sam/research/samSafeFetch.ts`, `samWebResearchHelpers.ts`, `samWebResearchTools.ts`, updates to `samChatTools.ts`, `samToolSelection.ts`, `samSystemPrompt.ts`, `SamChatAgent.ts`                                                              |
| SAM-3.5 | Dataset completeness, keyword intel & GSC fix       | `samGscBounding.ts`, `samKeywordResearchBounding.ts`, `samSavedKeywordsBounding.ts`, `samDatasetPaginator.ts`, `research/samKeywordIntelligence.ts`, `src/server/features/gsc/services/GscService.ts`                                                               |
| SAM-3.6 | Custom skills system                                | `src/shared/samSkills.ts`, `src/server/features/sam/skills/samSkillParser.ts`, `samSkillRepository.ts`, `samSkillOrchestrator.ts`, `src/serverFunctions/samSkills.ts`                                                                                               |
| SAM-3.7 | `human-first-seo-writer` reference skill            | `src/server/features/sam/skills/builtin/human-first-seo-writer/SKILL.md`, `builtinSkills.ts`                                                                                                                                                                        |
| SAM-3.8 | UI: execution profiles, progress, skills & MCP      | `src/client/features/sam/SamExecutionSettings.tsx`, `SamResearchProgress.tsx`, `skills/SamSkillsTab.tsx`, `skills/SamSkillEditorModal.tsx`, `skills/SamExternalMcpPanel.tsx`, updates to `SamChat.tsx`, `SamConversation.tsx`, `useSamReconciliation.ts`, `sam.tsx` |
| SAM-3.9 | Browser E2E, full regression, final report          | `e2e/sam-3-autonomous.spec.ts`, `docs/sam/sam-3-final-acceptance-report.md`                                                                                                                                                                                         |

---

## 5. Regression Risks & Mitigations

- **Duplicate assistant messages on auto-continuation:** Mitigated by `deduplicateSamMessages` + explicit `partialOutputTail` continuation + `completedToolKeys` rehydration.
- **Uncontrolled continuation / spend loops:** Mitigated by `samProgressGuard` (stops after 2 zero-progress segments or 3 zero-progress tool steps), persistent `cancelledAt`, `maxSegments`, and `maxBudgetUsd`.
- **Lint budget regressions (`.oxlintrc.json`):** Every new non-test file stays `<= 400` lines with modular helper decomposition, `.toSorted()`, `import type`, zero `any`.
- **SAM-2 test compatibility:** All new `SamTraceFrame` fields (`task?`) and `samGenerationPolicy` options are strictly optional and backwards-compatible.
- **Concurrent user changes:** Zero edits to any of the 31 pre-existing modified/untracked files.
