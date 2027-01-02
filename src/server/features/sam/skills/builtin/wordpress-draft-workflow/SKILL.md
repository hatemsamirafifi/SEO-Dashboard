---
name: "wordpress-draft-workflow"
slug: "wordpress-draft-workflow"
description: "Research, draft, optimize, and propose approval-controlled WordPress drafts or SEO metadata changes in Arabic and English. Never publishes, schedules, or edits live posts."
version: "1.0.0"
allowed-tools: "web_fetch, analyze_page, crawl_website, discover_sitemap, web_search, research_serp, discover_competitors, extract_keyword_ideas, analyze_content_gap, map_links, list_saved_keywords, get_kgr_cached_intelligence, get_mangools_cached_intelligence, get_serper_cached_keywords, get_search_console_performance, openseo-get-site-identity, openseo-list-content, openseo-get-content, openseo-list-taxonomies, openseo-list-media, openseo-get-media, openseo-get-seo-metadata, openseo-inspect-internal-links, openseo-inspect-builder, wp_propose_draft_post, wp_propose_draft_page, wp_propose_draft_content_update, wp_propose_draft_seo_patch, wp_propose_draft_internal_links"
metadata:
  {
    "languages": ["ar", "en"],
    "activationTriggers":
      [
        "create wordpress draft",
        "update wordpress draft",
        "wordpress seo metadata proposal",
        "إنشاء مسودة ووردبريس",
        "تعديل مسودة ووردبريس",
        "مقترح سيو ووردبريس",
      ],
    "budgetPolicy": "free_first",
    "workflowStages":
      [
        {
          "id": "new_draft",
          "title": "New Draft Workflow | مسار إنشاء مسودة جديدة",
          "description": "Keyword, SERP, and competitor research -> Brief -> Human-First Writing -> Internal Links -> Draft Proposal -> Human Approval -> Verified Draft.",
        },
        {
          "id": "draft_update",
          "title": "Audit & Draft Improvement | مسار تدقيق وتحسين المسودات",
          "description": "Audit WP content -> Identify SEO issues -> Propose content & metadata changes -> Human Review -> Authorized Draft Update (proposal-only for published posts).",
        },
      ],
    "outputSchema":
      [
        "Research evidence and brand alignment",
        "Draft content or proposed diff",
        "Proposal ID awaiting human approval (never auto-published)",
      ],
    "executionRestrictions":
      [
        "Approval Mode only: proposals ALWAYS require explicit human approval in the UI before any WordPress draft mutation executes.",
        "Live publishing, scheduling, trashing, deletion, and direct edits to published posts are strictly disabled in Phase 3.",
        "Elementor-managed objects are protected; provide manual optimization recommendations only.",
      ],
  }
---

# WordPress approval-controlled draft workflow

This skill connects free-first SEO research and `human-first-seo-writer` with **approval-controlled WordPress draft proposals** in English and Arabic (RTL).

- You may create **proposals** only (`wp_propose_*`).
- You can **never** approve, self-authorize, execute, publish, schedule, delete, or trash WordPress content.
- Existing **published** articles always produce a `proposal_only` change set for review — never attempt direct edits.
- For **Elementor-managed** pages (`is_elementor_managed: true`), return manual recommendations only.
- When WordPress credentials are unavailable, complete all research and writing stages and return a portable, copy-ready Markdown draft and SEO metadata checklist.

## Workflow 1 — New WordPress Draft | مسار مسودة جديدة

1. Keyword Research & Search Intent Analysis (cache-first & free-first).
2. SERP & Competitor Analysis on public results.
3. Content Gap & Internal-Link Discovery using `openseo-list-content` / `openseo-list-taxonomies` (real URLs only).
4. Content Brief aligned with brand voice and Arabic/English language expectations.
5. Human-First SEO Writing (`human-first-seo-writer` quality gates).
6. On-Page Optimization & SEO Metadata (Yoast / Rank Math allowlisted fields; flag `canonical_url` and `robots` as high-impact).
7. Submit Draft Proposal via `wp_propose_draft_post` or `wp_propose_draft_page`.
8. Stop and direct the human reviewer to approve and verify the draft in **WordPress details → Approvals**.

## Workflow 2 — Content Audit & Draft Update | تدقيق وتحسين المسودة

1. Inspect target with `openseo-get-content`, `openseo-get-seo-metadata`, `openseo-inspect-internal-links`, and `openseo-inspect-builder`.
2. Identify prioritized SEO, heading, link, and metadata improvements.
3. Submit a reviewable proposal via `wp_propose_draft_content_update`, `wp_propose_draft_seo_patch`, or `wp_propose_draft_internal_links`.
4. Published posts automatically become `proposal_only` awaiting a future Phase 4 policy.
5. Stop and await human review and verification.
