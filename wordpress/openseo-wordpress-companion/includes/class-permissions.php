<?php
/**
 * Role lifecycle and read permissions.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Permissions {
	public const CAP_READ         = 'openseo_mcp_read';
	public const CAP_READ_PRIVATE = 'openseo_mcp_read_private';
	public const ROLE_READER      = 'openseo_seo_reader';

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
		$required = array( 'read' => true, self::CAP_READ => true );
		$role     = get_role( self::ROLE_READER );

		if ( ! $role ) {
			add_role( self::ROLE_READER, __( 'OpenSEO SEO Reader', 'openseo-wordpress-companion' ), $required );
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

		foreach ( wp_roles()->role_objects as $role ) {
			foreach ( array( self::CAP_READ, self::CAP_READ_PRIVATE ) as $capability ) {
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

	public static function can_read_private(): bool {
		return true === self::can_access_mcp_server() && self::has_capability( self::CAP_READ_PRIVATE );
	}

	private static function has_capability( string $capability ): bool {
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
