# OpenSEO Phase 3.2 — Navigation, Scope Consistency, and UI Fixes (P3.2-T01)

**Verified Code Commit:** `b7ed6591ee30a5a28140e523c840368f1c33ebdb` (`b7ed6591`)

---

## 1. Root Causes Identified

1. **Standalone `/sam` sidebar hijack:** `Sidebar.tsx` matched `location.pathname.endsWith("/sam")` against both `/sam` and `/p/$projectId/sam`, while `AuthenticatedAppLayout` passed the remembered/fallback `sidebarProjectId` as `projectId`. Visiting standalone `/sam` therefore auto-selected the `Chat` tab, rendered the remembered project's `<SamSidebarPanel />`, and linked `MCP Manager` to `/p/<lastProjectId>/sam/mcp` instead of `/sam/mcp?scope=standalone`.
2. **Static `Connect -> MCP Manager` link target:** `connectNavGroup` in `src/client/navigation/items.ts` always pointed to `/sam/mcp` without search/scope awareness, even when the user was inside a project route (`/p/$projectId/...`).
3. **Asymmetric Scope Switcher transition:** Switching from standalone to a project inside `src/routes/_app/sam_.mcp.tsx` updated query parameters (`/sam/mcp?scope=project&projectId=...`) instead of navigating canonically to `/p/$projectId/sam/mcp` (unlike the reverse transition in `src/routes/_project/p/$projectId/sam_.mcp.tsx`).
4. **Literal Markdown backticks in `SamSkillsTab.tsx`:** Line 162 rendered ``(`SKILL.md`)`` as literal plain text rather than a `<code>` element.
5. **Missing accessible labels in `SamSkillsTab.tsx`:** Custom skill create/import inputs relied solely on `placeholder` attributes without `aria-label`.

---

## 2. Changes Applied

| File                                              | Fix                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/client/layout/AppShell.tsx`                  | Passes explicit `routeProjectId={projectId ?? null}` to `Sidebar` and `MobileSidebarDrawer` alongside fallback `sidebarProjectId`.                                                                                                                                                                       |
| `src/client/layout/AppShellParts.tsx`             | Forwards optional `routeProjectId` (default `null`) into `Sidebar`.                                                                                                                                                                                                                                      |
| `src/client/navigation/items.ts`                  | Added `getConnectNavGroup(scopeProjectId?)` returning `/p/$projectId/sam/mcp` for project scope or `/sam/mcp?scope=standalone` for standalone/global scope.                                                                                                                                              |
| `src/client/components/Sidebar.tsx`               | Distinguishes `onProjectSamRoute` from `onStandaloneSamRoute`; never renders `<SamSidebarPanel />` on standalone `/sam`; computes `activeMcpScopeProjectId` strictly from `routeProjectId` or explicit `/sam/mcp?scope=project&projectId=...` bookmark query params (never from remembered `projectId`). |
| `src/routes/_app/sam_.mcp.tsx`                    | `onScopeChange` now navigates canonically to `/p/$projectId/sam/mcp` when selecting a project, and to `/sam/mcp` when returning to standalone. Preserves backward compatibility for direct `/sam/mcp?scope=project&projectId=...` bookmarks.                                                             |
| `src/client/features/sam/skills/SamSkillsTab.tsx` | Replaced literal ``(`SKILL.md`)`` with styled `<code>SKILL.md</code>`; added `aria-label` to all 6 create/import form fields (`Skill slug`, `Skill display name`, `Skill short description`, `Skill allowed tools`, `Skill workflow instructions`, `Import SKILL.md markdown`).                          |

---

## 3. Verified Scope Consistency Matrix

| Route                                 | Sidebar View               | Sidebar `MCP Manager` Link  | Header / Tab Bar Link       | Skills Card Link                           |
| ------------------------------------- | -------------------------- | --------------------------- | --------------------------- | ------------------------------------------ |
| `/sam`                                | `Browse`                   | `/sam/mcp?scope=standalone` | `/sam/mcp?scope=standalone` | `/sam/mcp?scope=standalone`                |
| `/sam/mcp`                            | `Browse`                   | `/sam/mcp?scope=standalone` | Back to Standalone SAM      | N/A                                        |
| `/p/$projectId/sam`                   | `Chat` (`SamSidebarPanel`) | `/p/$projectId/sam/mcp`     | `/p/$projectId/sam/mcp`     | `/p/$projectId/sam/mcp`                    |
| `/p/$projectId/sam/mcp`               | `Browse`                   | `/p/$projectId/sam/mcp`     | Back to SAM Chat            | N/A                                        |
| `/p/$projectId/settings#external-mcp` | `Browse`                   | `/p/$projectId/sam/mcp`     | N/A                         | `#external-mcp` -> `/p/$projectId/sam/mcp` |
| `/settings`                           | `Browse`                   | `/sam/mcp?scope=standalone` | N/A                         | N/A                                        |

---

## 4. Tests & Browser Evidence

- **Unit/component regression tests:**
  - `src/client/components/Sidebar.scope.test.tsx` (`6/6` passed)
  - `src/client/features/sam/skills/SamSkillsTab.test.tsx` (`2/2` passed)
  - `src/client/layout/AppShell.test.tsx` (`11/11` passed)
- **Playwright Chrome E2E (`e2e/sam-mcp-manager.spec.ts`):** Extended with Scope Switcher canonical transition assertions, standalone `/sam` sidebar/header/Skills link checks, project `/p/$projectId/sam` link checks, and zero literal `` `SKILL.md` `` backticks check (`1 passed`, `23.0s`).
- **Live runtime Chrome verification (`http://127.0.0.1:3002`):**
  - `hasNewChatInSidebar: false` on `/sam`
  - All `MCP Manager` links on `/sam` and `/sam?tab=skills` resolve to `/sam/mcp?scope=standalone`
  - `hasBacktickSkillMd: false`, `anyBackticks: []`, `<code>SKILL.md</code>` rendered cleanly
  - Scope Switcher on `/sam/mcp` -> `NEW SMS` navigated canonically to `/p/367587e1-0c77-4d58-a2f8-7d7a171adfcb/sam/mcp`
  - Zero OpenSEO console errors and zero HTTP 4xx/5xx responses
- **Screenshots (`docs/sam/screenshots/phase-3.2/`):**
  - `live-standalone-sam-skills.png` (restarted live runtime `/sam?tab=skills`)
  - `live-project-mcp-manager.png` (restarted live runtime `/p/.../sam/mcp` after canonical Scope Switcher transition)
  - `overview-desktop.png`, `servers-desktop.png`, `tools-permissions-desktop.png`, `approvals-activity-desktop.png`, `security-settings-import.png`, `arabic-rtl-desktop.png`, `mobile-responsive.png` (fresh Phase 3.2 E2E run on `b7ed6591`)
