# OpenSEO WordPress Write Ability Contracts (`1.1.0`)

**Server:** `openseo-write-v1` (`/wp-json/openseo-mcp/v1/write` or `/?rest_route=/openseo-mcp/v1/write`)
**Source of truth:** `wordpress/openseo-wordpress-companion/includes/class-write-abilities.php`, `src/server/features/sam/wordpress/samWordPressWriteContracts.ts`, `src/shared/samWordPressWriteInputs.ts`

All 9 Phase 2 read abilities remain available unchanged on both servers. The 8 new Phase 3 abilities are exposed **only** on `openseo-write-v1`.

## 1. Ability Inventory

| Ability Slug                         | Kind        | Required WP Capability       | Mutating | Key Guards                                                                                                            |
| ------------------------------------ | ----------- | ---------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------- |
| `openseo/create-draft-post`          | Write       | `openseo_mcp_create_draft`   | Yes      | Forces `post_status=draft`; rejects forbidden keys; idempotency receipt; optional SEO patch + readback                |
| `openseo/create-draft-page`          | Write       | `openseo_mcp_create_draft`   | Yes      | Forces `post_status=draft`; validates readable `parent_id`; idempotency receipt; optional SEO patch                   |
| `openseo/get-draft-state`            | Read helper | Write-server access          | No       | Returns `concurrency_token`, component SHA-256 hashes, `builder`, `mutable_in_phase3`, `proposal_only`                |
| `openseo/update-draft-content`       | Write       | `openseo_mcp_edit_draft`     | Yes      | Requires `expected_concurrency_token`, `post_status=draft`, author check, Elementor/block guard, `GET_LOCK`           |
| `openseo/patch-draft-seo-metadata`   | Write       | `openseo_mcp_edit_draft_seo` | Yes      | Requires `expected_concurrency_token`, `post_status=draft`, allowlisted Yoast/Rank Math fields, `high_impact_changes` |
| `openseo/apply-draft-internal-links` | Write       | `openseo_mcp_edit_draft`     | Yes      | Supports `add_link`, `update_link`, `remove_link` (max 20); rejects external/XSS targets; Elementor/block guard       |
| `openseo/get-mutation-receipt`       | Read helper | Write-server access          | No       | Looks up durable receipt by `idempotency_key` scoped to current blog + actor                                          |
| `openseo/list-mutation-receipts`     | Read helper | Write-server access          | No       | Bounded paginated list (`per_page <= 50`) of receipts scoped to current blog + actor                                  |

## 2. Common Validation Constraints

- **`idempotency_key`**: `^[A-Za-z0-9._:-]{16,128}$`
- **`expected_concurrency_token`**: 64-character lowercase hex SHA-256 (`^[a-f0-9]{64}$`)
- **Size bounds**: `title <= 250 chars`, `content <= 131,072 bytes`, `excerpt <= 8,192 bytes`, `slug <= 200 chars`, `category_ids/tag_ids <= 50`, `targeted_replacements <= 20`, `operations <= 20`.
- **Forbidden input keys** (rejected immediately on all write abilities): `status`, `post_status`, `post_date`, `post_date_gmt`, `post_author`, `id`, `ID`, `meta`, `meta_input`, `post_type`, `post_password`, `comment_status`, `ping_status`.
- **Nested dispatch wrappers**: Never registered and never callable through generic wrapper tools.
- **Additive identity fields**: `openseo/get-site-identity` returns `current_user_scopes` booleans (`read_public`, `read_private`, `create_draft`, `edit_draft`, `edit_draft_seo`).

## 3. Output Envelope Summary

- **`wpDraftStateSchema` (`openseo/get-draft-state`)**:
  - `contract_version`, `post_id`, `post_type`, `post_status`, `post_author`, `post_modified_gmt`, `latest_revision_id`
  - `builder`: `{ post_id, builder, is_elementor_managed, safe_for_generic_content_edit }`
  - `content_sha256`, `taxonomies_sha256`, `seo_sha256`, `builder_sha256`, `concurrency_token`
  - `mutable_in_phase3`, `proposal_only`
- **`wpDraftMutationOutputSchema` (5 mutating abilities)**:
  - `contract_version`, `replayed`, `post_id`, `status` (always `"draft"`), `before_concurrency_token`, `after_concurrency_token`, `readback_verified`, `idempotency_key`, `receipt`
  - SEO patching also returns `seo_patch` including `readback_verified` and `high_impact_changes` (`["canonical_url"]`, `["robots"]`, etc.)
- **`wpGetMutationReceiptOutputSchema` / `wpListMutationReceiptsOutputSchema`**:
  - `receipt_id`, `blog_id`, `idempotency_key`, `actor_user_id`, `ability_slug`, `target_post_id`, `result_post_id`, `payload_hash`, `status` (`in_progress | succeeded | failed`), `before_concurrency_token`, `after_concurrency_token`, `error_code`, `receipt`, `created_at`, `completed_at`.
