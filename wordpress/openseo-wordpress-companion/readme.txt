=== OpenSEO WordPress Companion ===
Tags: seo, mcp, abilities
Requires at least: 6.9
Tested up to: 6.9.4
Requires PHP: 8.0
Stable tag: 1.1.1
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/old-licenses/gpl-2.0.html

Read-only WordPress MCP companion for OpenSEO.

== Description ==

OpenSEO WordPress Companion provides a dedicated read scope for OpenSEO using
the WordPress Abilities API and the official WordPress MCP Adapter 0.7.4 or later.
This foundation registers the OpenSEO Read ability category. The dedicated
server registers its REST route once the companion supplies read abilities.

== Installation ==

1. Install and activate the official WordPress MCP Adapter.
2. Install and activate OpenSEO WordPress Companion.
3. Assign the OpenSEO SEO Reader role to a dedicated account. The role grants
   only `read` and `openseo_mcp_read`. Administrators can also explicitly
   assign `openseo_mcp_read` to an existing account.

On multisite, access requires membership in the site receiving the request.
Site activation provisions the role on that site. Network activation provisions
it on the network's existing sites. The administrator can provision the role on
a newly created site by reactivating the plugin for the network.

The default scope covers published, password-free content from eligible public
post types. Media access also checks the visibility of any parent post. Access
to eligible private, unpublished, or password-protected content requires an
explicit grant of `openseo_mcp_read_private` in addition to `openseo_mcp_read`.

Deactivation preserves the role and its assignments. Uninstall removes the role
and strips both OpenSEO capabilities from WordPress roles. Administrators manage
capability grants made directly to user accounts. Site content is preserved.

== Changelog ==

= 1.1.1 =
* Upgraded draft mutation concurrency to atomic InnoDB transactions (`START TRANSACTION` + `FOR UPDATE` row and gap locks on `posts`, `postmeta`, and `term_relationships`), InnoDB engine verification (fail-closed on non-transactional tables), post-lock cache flushing, native WordPress `_edit_lock` protection, post-write invariant verification before commit, and deferred post-commit `save_post` dispatch. Verified all 10 Yoast SEO 28.0 and Rank Math 1.0.285 writable fields live.

= 1.1.0 =
* Added separate openseo-write-v1 server (/openseo-mcp/v1/write), least-privilege openseo_draft_writer role, durable receipt table, concurrency tokens, 8 draft-only write/SEO/link/receipt abilities, Yoast/Rank Math draft write+readback adapters, and Elementor mutation guard. Existing openseo_seo_reader role remains strictly read-only on upgrade.

= 1.0.0 =
* Added the reader role, permission checks, ability category, and dedicated MCP server wiring.
