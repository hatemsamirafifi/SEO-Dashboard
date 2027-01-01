<?php

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class RankMath_Adapter {
	private const META_KEYS = array(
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
				if ( is_string( $directive ) && preg_match( '~\A(?:index|noindex|follow|nofollow|noarchive|noimageindex|nosnippet|notranslate|none|all)\z~i', trim( $directive ) ) ) {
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
}
