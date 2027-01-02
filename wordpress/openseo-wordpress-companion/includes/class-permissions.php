<?php
/**
 * Role lifecycle, read permissions, and least-privilege draft-write permissions.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Permissions {
	public const CAP_READ               = 'openseo_mcp_read';
	public const CAP_READ_PRIVATE       = 'openseo_mcp_read_private';
	public const CAP_CREATE_DRAFT       = 'openseo_mcp_create_draft';
	public const CAP_EDIT_DRAFT         = 'openseo_mcp_edit_draft';
	public const CAP_EDIT_DRAFT_SEO     = 'openseo_mcp_edit_draft_seo';
	public const CAP_EDIT_OTHERS_DRAFTS = 'openseo_mcp_edit_others_drafts';

	public const ROLE_READER       = 'openseo_seo_reader';
	public const ROLE_DRAFT_WRITER = 'openseo_draft_writer';

	public const ALL_CAPS = array(
		self::CAP_READ,
		self::CAP_READ_PRIVATE,
		self::CAP_CREATE_DRAFT,
		self::CAP_EDIT_DRAFT,
		self::CAP_EDIT_DRAFT_SEO,
		self::CAP_EDIT_OTHERS_DRAFTS,
	);

	public const WRITE_SERVER_CAPS = array(
		self::CAP_CREATE_DRAFT,
		self::CAP_EDIT_DRAFT,
		self::CAP_EDIT_DRAFT_SEO,
	);

	public const WRITABLE_POST_TYPES = array( 'post', 'page' );

	private const EXCLUDED_POST_TYPES = array(
		'attachment',
		'revision',
		'nav_menu_item',
		'wp_block',
		'wp_template',
		'wp_template_part',
		'wp_global_styles',
		'wp_navigation',
		'wp_font_family',
		'wp_font_face',
		'elementor_library',
		'custom_css',
		'customize_changeset',
		'oembed_cache',
		'user_request',
	);

	public static function install_role_and_caps(): void {
		// Reader role stays strictly read-only across upgrades.
		self::sync_role(
			self::ROLE_READER,
			__( 'OpenSEO SEO Reader', 'openseo-wordpress-companion' ),
			array(
				'read'         => true,
				self::CAP_READ => true,
			)
		);

		// Draft writer role grants ONLY OpenSEO draft-scoped capabilities.
		// It intentionally omits edit_posts, edit_pages, publish_*, delete_*,
		// unfiltered_html, and manage_options so native REST writes remain 403.
		self::sync_role(
			self::ROLE_DRAFT_WRITER,
			__( 'OpenSEO Draft Writer', 'openseo-wordpress-companion' ),
			array(
				'read'                   => true,
				self::CAP_READ           => true,
				self::CAP_CREATE_DRAFT   => true,
				self::CAP_EDIT_DRAFT     => true,
				self::CAP_EDIT_DRAFT_SEO => true,
			)
		);
	}

	/** @param array<string, bool> $required */
	private static function sync_role( string $role_slug, string $display_name, array $required ): void {
		$role = get_role( $role_slug );
		if ( ! $role ) {
			add_role( $role_slug, $display_name, $required );
			return;
		}

		foreach ( array_keys( array_diff_key( $role->capabilities, $required ) ) as $capability ) {
			$role->remove_cap( $capability );
		}

		foreach ( $required as $capability => $grant ) {
			if ( ( $role->capabilities[ $capability ] ?? false ) !== $grant ) {
				$role->add_cap( $capability, $grant );
			}
		}
	}

	public static function remove_role_and_caps(): void {
		remove_role( self::ROLE_READER );
		remove_role( self::ROLE_DRAFT_WRITER );

		foreach ( wp_roles()->role_objects as $role ) {
			foreach ( self::ALL_CAPS as $capability ) {
				if ( array_key_exists( $capability, $role->capabilities ) ) {
					$role->remove_cap( $capability );
				}
			}
		}
	}

	/**
	 * Apply a role lifecycle operation to the existing sites in this network.
	 */
	public static function for_each_network_site( callable $operation ): void {
		$offset = 0;
		do {
			$site_ids = get_sites(
				array(
					'network_id' => get_current_network_id(),
					'fields'     => 'ids',
					'number'     => 100,
					'offset'     => $offset,
				)
			);

			foreach ( $site_ids as $site_id ) {
				switch_to_blog( (int) $site_id );
				try {
					$operation();
				} finally {
					restore_current_blog();
				}
			}

			$offset += count( $site_ids );
		} while ( count( $site_ids ) === 100 );
	}

	public static function can_access_mcp_server( ?\WP_REST_Request $request = null ): bool|\WP_Error {
		if ( ! is_user_logged_in() ) {
			return self::forbidden( __( 'Authentication is required.', 'openseo-wordpress-companion' ), 401 );
		}

		if ( is_multisite() && ! is_user_member_of_blog( get_current_user_id(), get_current_blog_id() ) ) {
			return self::forbidden( __( 'Access requires membership in this WordPress site.', 'openseo-wordpress-companion' ) );
		}

		if ( ! self::has_capability( self::CAP_READ ) ) {
			return self::forbidden( __( 'The OpenSEO read capability is required.', 'openseo-wordpress-companion' ) );
		}

		return true;
	}

	public static function can_access_write_mcp_server( ?\WP_REST_Request $request = null ): bool|\WP_Error {
		$access = self::can_access_mcp_server( $request );
		if ( true !== $access ) {
			return $access;
		}

		foreach ( self::WRITE_SERVER_CAPS as $capability ) {
			if ( self::has_capability( $capability ) ) {
				return true;
			}
		}

		return self::forbidden( __( 'An explicit OpenSEO draft-write capability is required.', 'openseo-wordpress-companion' ) );
	}

	public static function can_read_private(): bool {
		return true === self::can_access_mcp_server() && self::has_capability( self::CAP_READ_PRIVATE );
	}

	public static function can_create_draft_scope(): bool {
		return true === self::can_access_mcp_server() && self::has_capability( self::CAP_CREATE_DRAFT );
	}

	public static function can_edit_draft_scope(): bool {
		return true === self::can_access_mcp_server() && self::has_capability( self::CAP_EDIT_DRAFT );
	}

	public static function can_edit_draft_seo_scope(): bool {
		return true === self::can_access_mcp_server() && self::has_capability( self::CAP_EDIT_DRAFT_SEO );
	}

	public static function can_edit_others_drafts_scope(): bool {
		return true === self::can_access_mcp_server() && self::has_capability( self::CAP_EDIT_OTHERS_DRAFTS );
	}

	/**
	 * @return array<string, bool>
	 */
	public static function current_user_scopes(): array {
		return array(
			'read_public'        => true === self::can_access_mcp_server(),
			'read_private'       => self::can_read_private(),
			'create_draft'       => self::can_create_draft_scope(),
			'edit_draft'         => self::can_edit_draft_scope(),
			'edit_draft_seo'     => self::can_edit_draft_seo_scope(),
			'edit_others_drafts' => self::can_edit_others_drafts_scope(),
		);
	}

	public static function has_capability( string $capability ): bool {
		if ( ! current_user_can( $capability ) ) {
			return false;
		}

		// Core treats every capability as granted to network super admins.
		return ! is_multisite() || ! is_super_admin( get_current_user_id() )
			|| ! empty( wp_get_current_user()->allcaps[ $capability ] );
	}

	public static function is_eligible_post_type( string $post_type ): bool {
		if ( in_array( $post_type, self::EXCLUDED_POST_TYPES, true ) ) {
			return false;
		}

		$type = get_post_type_object( $post_type );

		return true === ( $type->public ?? false );
	}

	public static function is_writable_post_type( string $post_type ): bool {
		return in_array( $post_type, self::WRITABLE_POST_TYPES, true )
			&& self::is_eligible_post_type( $post_type );
	}

	public static function can_create_draft( string $post_type ): bool|\WP_Error {
		$access = self::can_access_mcp_server();
		if ( true !== $access ) {
			return $access;
		}

		if ( ! self::has_capability( self::CAP_CREATE_DRAFT ) ) {
			return self::forbidden( __( 'The OpenSEO draft creation capability is required.', 'openseo-wordpress-companion' ) );
		}

		if ( ! self::is_writable_post_type( $post_type ) ) {
			return self::forbidden( __( 'This post type is outside the OpenSEO draft-write scope.', 'openseo-wordpress-companion' ) );
		}

		return true;
	}

	/**
	 * @param object $post WordPress post or an object with the same post fields.
	 */
	public static function can_edit_draft( object $post ): bool|\WP_Error {
		return self::check_draft_write_access(
			$post,
			self::CAP_EDIT_DRAFT,
			__( 'The OpenSEO draft edit capability is required.', 'openseo-wordpress-companion' )
		);
	}

	/**
	 * @param object $post WordPress post or an object with the same post fields.
	 */
	public static function can_edit_draft_seo( object $post ): bool|\WP_Error {
		return self::check_draft_write_access(
			$post,
			self::CAP_EDIT_DRAFT_SEO,
			__( 'The OpenSEO draft SEO metadata capability is required.', 'openseo-wordpress-companion' )
		);
	}

	private static function check_draft_write_access( object $post, string $capability, string $missing_message ): bool|\WP_Error {
		$access = self::can_access_mcp_server();
		if ( true !== $access ) {
			return $access;
		}

		if ( ! self::has_capability( $capability ) ) {
			return self::forbidden( $missing_message );
		}

		$post_type = $post->post_type ?? null;
		if ( ! is_string( $post_type ) || ! self::is_writable_post_type( $post_type ) ) {
			return self::forbidden( __( 'This post type is outside the OpenSEO draft-write scope.', 'openseo-wordpress-companion' ) );
		}

		$status = $post->post_status ?? null;
		if ( 'draft' !== $status ) {
			return new \WP_Error(
				'openseo_published_immutable',
				__( 'Only unpublished draft objects can be modified in Phase 3.', 'openseo-wordpress-companion' ),
				array( 'status' => 403 )
			);
		}

		$author_id = (int) ( $post->post_author ?? 0 );
		if ( $author_id !== get_current_user_id() && ! self::has_capability( self::CAP_EDIT_OTHERS_DRAFTS ) ) {
			return self::forbidden( __( 'Draft modifications are restricted to drafts authored by this account.', 'openseo-wordpress-companion' ) );
		}

		return true;
	}

	/**
	 * @param object $post WordPress post or an object with the same post fields.
	 */
	public static function can_read_post( object $post ): bool|\WP_Error {
		$access = self::can_access_mcp_server();
		if ( true !== $access ) {
			return $access;
		}

		$post_type = $post->post_type ?? null;
		if ( ! is_string( $post_type ) || ! self::is_eligible_post_type( $post_type ) ) {
			return self::forbidden( __( 'This post type is outside the OpenSEO read scope.', 'openseo-wordpress-companion' ) );
		}

		// Allow draft-writer identities to inspect drafts they are authorized to create or edit.
		if ( 'draft' === ( $post->post_status ?? null )
			&& ( '' === ( $post->post_password ?? '' ) )
			&& self::is_writable_post_type( $post_type )
			&& ( self::has_capability( self::CAP_CREATE_DRAFT )
				|| self::has_capability( self::CAP_EDIT_DRAFT )
				|| self::has_capability( self::CAP_EDIT_DRAFT_SEO ) )
		) {
			$author_id = (int) ( $post->post_author ?? 0 );
			if ( $author_id === get_current_user_id() || self::has_capability( self::CAP_EDIT_OTHERS_DRAFTS ) ) {
				return true;
			}
		}

		return self::check_visibility( $post, array( 'publish' ) );
	}

	/**
	 * @param object $attachment WordPress attachment or an object with the same post fields.
	 */
	public static function can_read_media( object $attachment ): bool|\WP_Error {
		$access = self::can_access_mcp_server();
		if ( true !== $access ) {
			return $access;
		}

		if ( 'attachment' !== ( $attachment->post_type ?? null ) ) {
			return self::forbidden( __( 'Only attachments are eligible for OpenSEO media access.', 'openseo-wordpress-companion' ) );
		}

		$visibility = self::check_visibility( $attachment, array( 'inherit', 'publish' ) );
		if ( true !== $visibility ) {
			return $visibility;
		}

		$parent_id = (int) ( $attachment->post_parent ?? 0 );
		if ( $parent_id > 0 ) {
			$parent = get_post( $parent_id );
			if ( ! $parent ) {
				return self::forbidden( __( 'The attachment parent is unavailable.', 'openseo-wordpress-companion' ) );
			}

			return self::can_read_post( $parent );
		}

		return true;
	}

	private static function check_visibility( object $post, array $public_statuses ): bool|\WP_Error {
		$status   = $post->post_status ?? null;
		$password = $post->post_password ?? null;

		if ( in_array( $status, $public_statuses, true ) && '' === $password ) {
			return true;
		}

		// The explicit OpenSEO private scope also authorizes private posts without editorial access.
		if ( is_string( $password )
			&& in_array( $status, array_merge( $public_statuses, array( 'private', 'draft', 'pending', 'future' ) ), true )
			&& self::can_read_private()
		) {
			return true;
		}

		return self::forbidden( __( 'This content is outside the OpenSEO read scope.', 'openseo-wordpress-companion' ) );
	}

	private static function forbidden( string $message, int $status = 403 ): \WP_Error {
		return new \WP_Error( 'openseo_forbidden', $message, array( 'status' => $status ) );
	}
}
