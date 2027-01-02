<?php

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class RankMath_Adapter {
	public const META_KEYS = array(
		'seo_title'           => 'rank_math_title',
		'meta_description'    => 'rank_math_description',
		'focus_keyword'       => 'rank_math_focus_keyword',
		'canonical_url'       => 'rank_math_canonical_url',
		'og_title'            => 'rank_math_facebook_title',
		'og_description'      => 'rank_math_facebook_description',
		'og_image'            => 'rank_math_facebook_image',
		'twitter_title'       => 'rank_math_twitter_title',
		'twitter_description' => 'rank_math_twitter_description',
	);

	public const ALLOWED_ROBOTS = array(
		'index', 'noindex', 'follow', 'nofollow', 'noarchive', 'noimageindex', 'nosnippet', 'notranslate', 'none', 'all',
	);

	public static function inspect_post( int $id ): array {
		$fields = array();
		foreach ( self::META_KEYS as $field => $key ) {
			$value = get_post_meta( $id, $key, true );
			if ( is_string( $value ) && '' !== trim( $value ) ) {
				$fields[ $field ] = Seo_Adapter_Manager::field( $value, 'explicit', $key );
			}
		}

		$stored = get_post_meta( $id, 'rank_math_robots', true );
		if ( is_array( $stored ) ) {
			$robots = array();
			foreach ( $stored as $directive ) {
				if ( is_string( $directive ) && in_array( strtolower( trim( $directive ) ), self::ALLOWED_ROBOTS, true ) ) {
					$robots[] = strtolower( trim( $directive ) );
				}
			}
			if ( $robots ) {
				$fields['robots'] = Seo_Adapter_Manager::field( array_values( array_unique( $robots ) ), 'explicit', 'rank_math_robots' );
			}
		}

		$schema = get_post_meta( $id, 'rank_math_rich_snippet', true );
		if ( is_string( $schema ) && '' !== trim( $schema ) ) {
			$fields['structured_data_summary'] = Seo_Adapter_Manager::field( array( 'type' => $schema ), 'explicit', 'rank_math_rich_snippet' );
		}

		return $fields;
	}

	/**
	 * Apply validated allowlisted Rank Math draft SEO metadata operations.
	 *
	 * @param array<string, array{action: string, value?: mixed}> $patch
	 * @return true|\WP_Error
	 */
	public static function patch_post( int $id, array $patch, bool $dispatch_save_post = true ): bool|\WP_Error {
		foreach ( $patch as $field => $op ) {
			if ( 'robots' === $field ) {
				if ( 'clear' === $op['action'] ) {
					delete_post_meta( $id, 'rank_math_robots' );
					continue;
				}
				/** @var list<string> $directives */
				$directives = $op['value'];
				if ( array_diff( $directives, self::ALLOWED_ROBOTS ) ) {
					return new \WP_Error(
						'openseo_invalid_input',
						__( 'Unsupported Rank Math robots directive.', 'openseo-wordpress-companion' ),
						array( 'status' => 400 )
					);
				}
				if ( in_array( 'noindex', $directives, true ) && in_array( 'index', $directives, true ) ) {
					return new \WP_Error( 'openseo_invalid_input', __( 'Cannot set both index and noindex.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
				}
				update_post_meta( $id, 'rank_math_robots', array_values( array_unique( $directives ) ) );
				continue;
			}

			if ( ! isset( self::META_KEYS[ $field ] ) ) {
				return new \WP_Error( 'openseo_unsupported_seo_field', __( 'Unsupported Rank Math SEO metadata field.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
			}
			$key = self::META_KEYS[ $field ];
			if ( 'clear' === $op['action'] ) {
				delete_post_meta( $id, $key );
			} else {
				update_post_meta( $id, $key, (string) $op['value'] );
			}
		}

		if ( function_exists( 'clean_post_cache' ) ) {
			clean_post_cache( $id );
		}
		if ( $dispatch_save_post && function_exists( 'do_action' ) ) {
			do_action( 'save_post', $id, get_post( $id ), true );
		}
		return true;
	}
}
