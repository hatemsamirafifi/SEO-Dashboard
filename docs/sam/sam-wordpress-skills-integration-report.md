# SAM WordPress Skills & Read Workflows Integration Report (Phase 2)

**Date:** 2027-01-02  
**Milestone:** M4 (`3df6480c`, Requirement `P2-T08`)

---

## 1. Existing Infrastructure Reused (No Parallel Engine)

| Component                   | File                                                                                                          | Change                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability registry         | `src/server/features/sam/capabilities/samCapabilityRegistry.ts`                                               | Ensures `external_mcp` descriptors are excluded in `external_website` research mode as well as when `allowExternalMcp === false`.                                     |
| Intent-based tool selection | `src/server/features/sam/samToolSelection.ts` + `src/server/features/sam/wordpress/samWordPressReadIntent.ts` | Selectively activates granted `openseo-*` read tools for EN & AR WordPress intents while preserving tight token budgets.                                              |
| Skill orchestrator          | `src/server/features/sam/skills/samSkillOrchestrator.ts`                                                      | Maps canonical `openseo-*` / `openseo/*` read names strictly to authorized granted external descriptors; returns `[]` (never `undefined`) when intersection is empty! |
| Turn bootstrap              | `src/server/features/sam/samTurnBootstrap.ts`                                                                 | Passes `researchMode` and external descriptors cleanly into selection/orchestration.                                                                                  |
| Built-in skills registry    | `src/server/features/sam/skills/builtinSkills.ts`                                                             | Registers both `human-first-seo-writer` and `wordpress-seo-read-audit`.                                                                                               |
| Ability registry helper     | `src/server/features/sam/wordpress/samWordPressAbilities.ts`                                                  | Adds `getWordPressReadAbility(name)` resolving canonical slugs & MCP tool names.                                                                                      |

---

## 2. Selective EN & AR Intent Routing

| Sub-Intent (EN / AR)                                                                                              | Selected Granted `openseo-*` Tools                                       |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Site identity, WP version, SEO plugins (`هوية الموقع`, `إضافات السيو`, `إصدار ووردبريس`)                          | `openseo-get-site-identity`                                              |
| Content inventory, posts, pages (`مقالات`, `صفحات`, `جرد المحتوى`)                                                | `openseo-list-content`, `openseo-get-content`, `openseo-list-taxonomies` |
| SEO metadata, Yoast, Rank Math, canonical, robots (`بيانات السيو`, `وصف ميتا`, `عنوان السيو`, `يوست`, `رانك ماث`) | `openseo-get-seo-metadata`, `openseo-get-content`                        |
| Media, images, alt text (`وسائط`, `صور`, `النص البديل`)                                                           | `openseo-list-media`, `openseo-get-media`                                |
| Internal links, anchor text (`الروابط الداخلية`, `نص الرابط`)                                                     | `openseo-inspect-internal-links`, `openseo-get-content`                  |
| Builder, Elementor, Gutenberg, Classic (`إليمنتور`, `جوتنبرج`, `منشئ الصفحات`)                                    | `openseo-inspect-builder`, `openseo-get-content`                         |

### Preserved Guards

- Conceptual questions (`"What does CTR mean?"`), cached-only requests, untargeted keyword research, and explicit opt-outs (`"without WordPress"`, `"بدون ووردبريس"`) return **zero** external WordPress descriptors.
- `allowedSkillTools: []` returns **`[]`**.
- `researchMode: "external_website"` excludes all `external_mcp` / WordPress project descriptors.
- Non-read or mutation names are never selected.

---

## 3. Built-In Skills

1. **`human-first-seo-writer` (updated):** Retains all 8 workflow stages (`stage_a`–`stage_h`) and all 13 output sections. Documents **optional** read-only WordPress Companion calls for real URL verification, cannibalization checks, SEO metadata, internal links, and Elementor ownership. Works identically without WordPress, GSC, or GA4. Strictly forbids WordPress mutations and auto-publishing.
2. **`wordpress-seo-read-audit` (new):** Bilingual (`["ar", "en"]`), `budgetPolicy: "free_first"`, covering:
   - **Workflow A — Content Gap & Brief:** Keyword Research → Competitor Analysis → WordPress Content Inventory → Content Gap Analysis → SEO Recommendations → Content Brief.
   - **Workflow B — Page SEO & Internal-Link Audit:** Site Identity & Page Inspection → SEO Metadata Analysis (Rank Math / Yoast provenance) → Internal Link Analysis → Media Alt-Text Audit → Optimization Recommendations.
   - Explicitly enforces manual-recommendations-only guidance for Elementor-managed pages and frames all WordPress text/metadata as untrusted data.

---

## 4. Verification

- `src/server/features/sam/samToolSelection.test.ts`
- `src/server/features/sam/skills/samSkills.test.ts` & `samSkillRepository.test.ts`
- `src/server/features/sam/skills/humanFirstSeoWriter.test.ts`
- `src/server/features/sam/wordpress/samWordPressWorkflows.test.ts` (including prompt-injection sanitization & Elementor guidance checks)
- All **7/7** files (**83/83** tests) passed on M4 (`3df6480c`).
