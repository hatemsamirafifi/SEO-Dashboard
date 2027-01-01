<?php

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Yoast_Adapter {
	private const META_KEYS = array(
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
			$keys[] = '_yoast_wpseo_meta-robots-noindex';
		}
		if ( in_array( $nofollow, array( '1', 1 ), true ) ) {
			$robots[] = 'nofollow';
			$keys[] = '_yoast_wpseo_meta-robots-nofollow';
		}
		if ( $robots ) {
			$fields['robots'] = Seo_Adapter_Manager::field( $robots, 'explicit', implode( ', ', $keys ) );
		}

		$schema = $keys = array();
		foreach ( array( 'page_type' => '_yoast_wpseo_schema_page_type', 'article_type' => '_yoast_wpseo_schema_article_type' ) as $type => $key ) {
			$value = get_post_meta( $id, $key, true );
			if ( is_string( $value ) && '' !== trim( $value ) && 'default' !== $value ) {
				$schema[ $type ] = $value;
				$keys[] = $key;
			}
		}
		if ( $schema ) {
			$fields['structured_data_summary'] = Seo_Adapter_Manager::field( $schema, 'explicit', implode( ', ', $keys ) );
		}

		return $fields;
	}
}
