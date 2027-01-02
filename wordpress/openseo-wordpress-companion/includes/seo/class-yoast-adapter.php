<?php

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Yoast_Adapter {
	public const META_KEYS = array(
		'seo_title'           => '_yoast_wpseo_title',
		'meta_description'    => '_yoast_wpseo_metadesc',
		'focus_keyword'       => '_yoast_wpseo_focuskw',
		'canonical_url'       => '_yoast_wpseo_canonical',
		'og_title'            => '_yoast_wpseo_opengraph-title',
		'og_description'      => '_yoast_wpseo_opengraph-description',
		'og_image'            => '_yoast_wpseo_opengraph-image',
		'twitter_title'       => '_yoast_wpseo_twitter-title',
		'twitter_description' => '_yoast_wpseo_twitter-description',
	);

	public static function inspect_post( int $id ): array {
		$fields = array();
		foreach ( self::META_KEYS as $field => $key ) {
			$value = get_post_meta( $id, $key, true );
			if ( is_string( $value ) && '' !== trim( $value ) ) {
				$fields[ $field ] = Seo_Adapter_Manager::field( $value, 'explicit', $key );
			}
		}

		$noindex  = get_post_meta( $id, '_yoast_wpseo_meta-robots-noindex', true );
		$nofollow = get_post_meta( $id, '_yoast_wpseo_meta-robots-nofollow', true );
		$robots   = $keys = array();
		if ( in_array( $noindex, array( '1', 1, '2', 2 ), true ) ) {
			$robots[] = 1 === (int) $noindex ? 'noindex' : 'index';
			$keys[]   = '_yoast_wpseo_meta-robots-noindex';
		}
		if ( in_array( $nofollow, array( '1', 1 ), true ) ) {
			$robots[] = 'nofollow';
			$keys[]   = '_yoast_wpseo_meta-robots-nofollow';
		}
		if ( $robots ) {
			$fields['robots'] = Seo_Adapter_Manager::field( $robots, 'explicit', implode( ', ', $keys ) );
		}

		$schema = $keys = array();
		foreach ( array( 'page_type' => '_yoast_wpseo_schema_page_type', 'article_type' => '_yoast_wpseo_schema_article_type' ) as $type => $key ) {
			$value = get_post_meta( $id, $key, true );
			if ( is_string( $value ) && '' !== trim( $value ) && 'default' !== $value ) {
				$schema[ $type ] = $value;
				$keys[]          = $key;
			}
		}
		if ( $schema ) {
			$fields['structured_data_summary'] = Seo_Adapter_Manager::field( $schema, 'explicit', implode( ', ', $keys ) );
		}

		return $fields;
	}

	/**
	 * Apply validated allowlisted Yoast draft SEO metadata operations.
	 *
	 * Yoast stores robots directives using separate numeric flags for noindex
	 * (1 = noindex, 2 = index) and nofollow (1 = nofollow). Only those verified
	 * directives are writable; other directives are rejected cleanly.
	 *
	 * @param array<string, array{action: string, value?: mixed}> $patch
	 * @return true|\WP_Error
	 */
	public static function patch_post( int $id, array $patch, bool $dispatch_save_post = true ): bool|\WP_Error {
		foreach ( $patch as $field => $op ) {
			if ( 'robots' === $field ) {
				if ( 'clear' === $op['action'] ) {
					delete_post_meta( $id, '_yoast_wpseo_meta-robots-noindex' );
					delete_post_meta( $id, '_yoast_wpseo_meta-robots-nofollow' );
					continue;
				}
				/** @var list<string> $directives */
				$directives = $op['value'];
				$unsupported = array_diff( $directives, array( 'index', 'noindex', 'follow', 'nofollow' ) );
				if ( $unsupported ) {
					return new \WP_Error(
						'openseo_unsupported_seo_field',
						__( 'Yoast SEO supports only index, noindex, follow, and nofollow directives via post metadata.', 'openseo-wordpress-companion' ),
						array( 'status' => 400 )
					);
				}
				if ( in_array( 'noindex', $directives, true ) && in_array( 'index', $directives, true ) ) {
					return new \WP_Error( 'openseo_invalid_input', __( 'Cannot set both index and noindex.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
				}
				if ( in_array( 'noindex', $directives, true ) ) {
					update_post_meta( $id, '_yoast_wpseo_meta-robots-noindex', '1' );
				} elseif ( in_array( 'index', $directives, true ) ) {
					update_post_meta( $id, '_yoast_wpseo_meta-robots-noindex', '2' );
				} else {
					delete_post_meta( $id, '_yoast_wpseo_meta-robots-noindex' );
				}
				if ( in_array( 'nofollow', $directives, true ) ) {
					update_post_meta( $id, '_yoast_wpseo_meta-robots-nofollow', '1' );
				} else {
					delete_post_meta( $id, '_yoast_wpseo_meta-robots-nofollow' );
				}
				continue;
			}

			if ( ! isset( self::META_KEYS[ $field ] ) ) {
				return new \WP_Error( 'openseo_unsupported_seo_field', __( 'Unsupported Yoast SEO metadata field.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
			}
			$key = self::META_KEYS[ $field ];
			if ( 'clear' === $op['action'] ) {
				delete_post_meta( $id, $key );
			} else {
				update_post_meta( $id, $key, (string) $op['value'] );
			}
		}

		// Refresh caches and optionally notify Yoast indexable rebuilders (deferred post-commit inside atomic tx).
		if ( function_exists( 'clean_post_cache' ) ) {
			clean_post_cache( $id );
		}
		if ( $dispatch_save_post && function_exists( 'do_action' ) ) {
			do_action( 'save_post', $id, get_post( $id ), true );
		}
		return true;
	}
}
