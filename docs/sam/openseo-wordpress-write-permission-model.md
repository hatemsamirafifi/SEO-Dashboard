# OpenSEO WordPress Write Permission Model (Phase 3)

**Companion Plugin version:** `1.1.0` (`GPL-2.0-or-later`)
**Source of truth:** `wordpress/openseo-wordpress-companion/includes/class-permissions.php`, `includes/class-mcp-server.php`, `includes/class-write-abilities.php`

## 1. Design Goals

Phase 3 keeps the Phase 2 read-only boundary intact and introduces a separate, least-privilege **draft-only** write identity enforced on the WordPress side — independent of SAM.

1. **Zero editorial/admin capabilities required:** Neither `openseo_seo_reader` nor `openseo_draft_writer` receives `edit_posts`, `edit_pages`, `publish_posts`, `publish_pages`, `edit_published_posts`, `delete_posts`, `unfiltered_html`, or `manage_options`.
2. **Native WordPress REST writes remain denied:** Because core REST endpoints check `edit_posts` / `publish_posts`, a compromised `openseo_draft_writer` Application Password receives HTTP `403` from `POST /wp-json/wp/v2/posts`. (Verified live on Site A in `phase3-live-evidence.json`: `nativeRestWriteDeniedStatus: 403`.)
3. **Separate MCP server routes:**
   - Read-only server (`openseo-read-v1`): `/wp-json/openseo-mcp/v1/mcp` (`/?rest_route=/openseo-mcp/v1/mcp`) — strictly **9** read tools.
   - Draft-write server (`openseo-write-v1`): `/wp-json/openseo-mcp/v1/write` (`/?rest_route=/openseo-mcp/v1/write`) — **17** tools (`9` read + `8` write/receipt abilities).
4. **Reader cannot reach write server:** `openseo_seo_reader` is rejected on `/openseo-mcp/v1/write` both at transport admission and inside every write ability callback.

## 2. Roles and Capabilities

| Role Slug              | Display Name         | Exact Capabilities Granted                                                                                     | Explicitly Omitted                                                                                                         |
| ---------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `openseo_seo_reader`   | OpenSEO SEO Reader   | `read`, `openseo_mcp_read`                                                                                     | All `edit_*`, `publish_*`, `delete_*`, `unfiltered_html`, `manage_options`, all `openseo_mcp_*` write caps                 |
| `openseo_draft_writer` | OpenSEO Draft Writer | `read`, `openseo_mcp_read`, `openseo_mcp_create_draft`, `openseo_mcp_edit_draft`, `openseo_mcp_edit_draft_seo` | `edit_posts`, `edit_pages`, `publish_*`, `delete_*`, `unfiltered_html`, `manage_options`, `openseo_mcp_edit_others_drafts` |

Optional site-operator capability (NOT granted by default):

- `openseo_mcp_edit_others_drafts` — allows editing drafts authored by another user. Without it, `openseo_draft_writer` may edit only drafts it owns (`post_author === current_user_id`).
- `openseo_mcp_read_private` — from Phase 2, allows reading private/unpublished/protected content when explicitly granted by an administrator.

## 3. Live Capability Verification (Sites A & B)

After upgrading both disposable WordPress containers from `1.0.0` to `dist/wordpress/openseo-wordpress-companion-1.1.0.zip` and running `Permissions::install_role_and_caps()`:

- **Site A (`wpa_`):**
  - `READER_CAPS=["read","openseo_mcp_read"]`
  - `WRITER_CAPS=["read","openseo_mcp_read","openseo_mcp_create_draft","openseo_mcp_edit_draft","openseo_mcp_edit_draft_seo"]`
- **Site B (`wpb_`):**
  - `READER_CAPS=["read","openseo_mcp_read"]`
  - `WRITER_CAPS=["read","openseo_mcp_read","openseo_mcp_create_draft","openseo_mcp_edit_draft","openseo_mcp_edit_draft_seo"]`

## 4. Object-Level & Content-State Enforcement

Every mutating ability in `Write_Abilities` enforces on the WordPress server:

1. **Writable post types:** Only `post` and `page` (`Permissions::WRITABLE_POST_TYPES`). Excluded types (`attachment`, `revision`, `elementor_library`, etc.) and custom post types are rejected.
2. **Draft-only status:** `post_status` is forced to `draft` on creation; forbidden input keys (`status`, `post_status`, `post_date`, `post_date_gmt`, `post_author`, `id`, `ID`, `meta`, `meta_input`, `post_type`, `post_password`, `comment_status`, `ping_status`) are rejected before execution.
3. **Existing-object checks:** Mutations require `post_status === 'draft'`. Published (`publish`), scheduled (`future`), private (`private`), pending, trash, and auto-draft objects are rejected.
4. **Elementor & builder protection:** `Builder_Inspector::assert_safe_for_draft_mutation()` rejects Elementor-managed objects (`openseo_elementor_protected`) and unsupported/unknown block structures for content/link edits.
5. **Multisite isolation:** Non-members are denied even if capabilities exist; multisite super admins still require explicit OpenSEO capability grants rather than wildcard `is_super_admin()` bypass.

## 5. SAM-Side Layered Enforcement

SAM mirrors and tightens these rules independently:

- Tool grants default to **deny**. Mutating abilities (`create-draft-post`, `create-draft-page`, `update-draft-content`, `patch-draft-seo-metadata`, `apply-draft-internal-links`) require `allow_write_with_approval` — never `allow_read`.
- Non-mutating write-server helpers (`get-draft-state`, `get-mutation-receipt`, `list-mutation-receipts`) may receive `allow_read` only on `/openseo-mcp/v1/write`.
- Execution mode defaults to `analysis_only`. Switching to `approval_required` enables only human-approved draft-only writes; `autonomous` is hard-rejected at the repository and handler boundaries.
- LLM tools (`wp_propose_*`) may only create `pending` or `proposal_only` records — they cannot grant permissions, approve, execute, or publish.
