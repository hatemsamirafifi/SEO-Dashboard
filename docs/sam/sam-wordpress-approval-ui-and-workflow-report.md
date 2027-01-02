# SAM WordPress Approval UI & Workflow Report (Phase 3)

**Components modified/added (zero duplicate dashboards):**

- `src/client/features/sam/skills/SamWordPressEndpointFields.tsx` — Added WordPress server channel selector (`Read-only (/openseo-mcp/v1/mcp)` vs `Approval-controlled draft writes (/openseo-mcp/v1/write)`).
- `src/client/features/sam/skills/SamExternalMcpConnectionPanels.tsx` — Added explicit `Allow with approval` grant control strictly for eligible allowlisted `/write` tools.
- `src/client/features/sam/skills/SamWordPressDetailsDrawer.tsx` — Added Execution mode selector (`analysis_only`, `approval_required`, with `autonomous` visibly **disabled**) and embedded `SamWordPressApprovalQueue` for `/write` connections.
- `src/client/features/sam/skills/SamWordPressApprovalQueue.tsx` — Lists proposals with status/execution/risk badges and server-backed `Review diff`, `Approve`, `Execute draft`, `Reconcile`, `Reject`, and `Cancel` actions.
- `src/client/features/sam/skills/SamWordPressProposalForm.tsx` — Compact collapsible `New draft proposal` form wired directly to `proposeWordPressMutationFn` (proposal-only; no approval, execution, or publish shortcut).
- `src/client/features/sam/skills/SamWordPressApprovalDiff.tsx` — Side-by-side Current vs Proposed content diff, SEO metadata change table with `High impact` badges, internal link change list, base concurrency token, expiry, `proposal_only` alert for published targets, and verified draft receipt banner.

## 1. Accessibility & Arabic RTL

- All user content (`title`, `excerpt`, `content`, SEO titles/descriptions, anchor text, `diff.summary`) uses `dir="auto"`.
- Technical identifiers (URLs, ability slugs, concurrency tokens, post IDs, receipt IDs, canonical URLs) use `dir="ltr"` with `break-all` where needed.
- Warnings and status feedback use `role="alert"` and `role="status"`.
- No secrets or Application Passwords are ever rendered in DOM, state, errors, or transcripts.

## 2. SAM Tools & Skills Integration

- `src/server/features/sam/wordpress/samWordPressProposalTools.ts` exposes proposal-only `wp_propose_*` tools wired into `samTurnBootstrap.ts`. The LLM can create `pending` / `proposal_only` records only; it has zero access to approve, execute, grant, or mode-change operations.
- `src/server/features/sam/skills/builtin/wordpress-draft-workflow/SKILL.md` (registered in `builtinSkills.ts`) guides the end-to-end SEO workflow: research → content gap → brief → draft writing (`human-first-seo-writer`) → draft proposal → human diff review → human approval → single draft execution → receipt verification.
- `src/server/features/sam/skills/builtin/human-first-seo-writer/SKILL.md` updated to support Phase 3 draft proposals while preserving portable output when WordPress/GSC/GA4 are absent.
- Free-first and cache-first SEO research remains completely unchanged; no paid DataForSEO calls were added.
