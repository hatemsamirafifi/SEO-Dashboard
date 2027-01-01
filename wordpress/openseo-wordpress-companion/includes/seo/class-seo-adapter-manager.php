<?php

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Seo_Adapter_Manager {
	public const FIELDS = array(
		'seo_title', 'meta_description', 'canonical_url', 'robots', 'focus_keyword',
		'og_title', 'og_description', 'og_image', 'twitter_title', 'twitter_description', 'structured_data_summary',
	);

	public static function detect_plugins(): array {
		$elementor = Builder_Inspector::detect_installed_builders()['elementor'];
		return array(
			self::plugin( 'wordpress-seo', 'seo', 'Yoast SEO', 'WPSEO_VERSION', 'supported_read' ),
			self::plugin( 'seo-by-rank-math', 'seo', 'Rank Math', 'RANK_MATH_VERSION', 'supported_read', class_exists( '\RankMath' ) ),
			self::plugin( 'wp-seopress', 'seo', 'SEOPress', 'SEOPRESS_VERSION', 'detection_only' ),
			self::plugin( 'all-in-one-seo-pack', 'seo', 'All in One SEO', 'AIOSEO_VERSION', 'detection_only' ),
			self::plugin( 'elementor', 'builder', 'Elementor', 'ELEMENTOR_VERSION', 'ownership_detection_only', $elementor['detected'] ),
			self::plugin( 'mcp-adapter', 'mcp', 'WordPress MCP Adapter', 'WP_MCP_VERSION', 'supported' ),
		);
	}

	private static function plugin( string $slug, string $kind, string $name, string $version_constant, string $status, bool $loaded = false ): array {
		$version = defined( $version_constant ) ? (string) constant( $version_constant ) : null;
		$active  = null !== $version || $loaded;

		return array(
			'plugin_slug'    => $slug,
			'plugin_kind'    => $kind,
			'display_name'   => $name,
			'version'        => $version,
			'active'         => $active,
			'support_status' => $active ? $status : 'inactive',
		);
	}

	public static function field( mixed $value, string $source, string $provenance ): array {
		return array( 'value' => $value, 'source' => $source, 'provenance' => $provenance, 'read_only' => true );
	}

	public static function inspect_post( object $post, bool $verify_rendered_head = false ): array {
		$id       = (int) $post->ID;
		$plugin   = 'wordpress_core';
		$stored   = $warnings = array();
		$active   = array_column(
			array_filter( self::detect_plugins(), static fn( array $entry ): bool => 'seo' === $entry['plugin_kind'] && $entry['active'] ),
			null,
			'plugin_slug'
		);

		if ( isset( $active['wordpress-seo'] ) ) {
			$plugin = 'wordpress-seo';
			$stored = Yoast_Adapter::inspect_post( $id );
		} elseif ( isset( $active['seo-by-rank-math'] ) ) {
			$plugin = 'seo-by-rank-math';
			$stored = RankMath_Adapter::inspect_post( $id );
		}
		$version = $active[ $plugin ]['version'] ?? null;
		if ( count( $active ) > 1 ) {
			$warnings[] = 'Multiple SEO plugins are active. Stored overrides come from one adapter, with Yoast taking precedence over Rank Math.';
		}
		if ( 'wordpress_core' === $plugin && $active ) {
			$warnings[] = 'The active SEO plugins support detection only. Using WordPress core fallback metadata.';
		}
		$warnings[] = 'Stored overrides may include template variables. Generated defaults and frontend markup are outside the stored metadata contract.';

		$stored['seo_title'] ??= self::field( (string) $post->post_title, 'inherited', 'wp_posts.post_title' );
		$fields = $unsupported = array();
		foreach ( self::FIELDS as $name ) {
			if ( isset( $stored[ $name ] ) ) {
				$fields[ $name ] = $stored[ $name ];
			} else {
				$fields[ $name ] = self::field( null, 'unsupported', 'No stored override or verified local value.' );
				$unsupported[] = $name;
			}
		}

		$status  = 'not_requested';
		$summary = null;
		if ( $verify_rendered_head ) {
			$status = 'unsupported';
			// The core title API is context-sensitive. Use it only in the matching singular query.
			if ( ! $active && function_exists( 'wp_get_document_title' ) && is_singular()
				&& $id === get_queried_object_id() && 'publish' === $post->post_status && '' === $post->post_password ) {
				$status  = 'available';
				$title   = wp_get_document_title();
				$fields['seo_title'] = self::field( $title, 'effective', 'wp_get_document_title' );
				$summary = array( 'title' => $title, 'meta_description' => null, 'canonical' => null, 'robots' => null );
				$warnings[] = 'The summary contains the local WordPress document title only.';
			} else {
				$warnings[] = 'Head verification requires a matching singular WordPress core query with no SEO plugin active.';
			}
		}

		return array(
			'post_id'               => $id,
			'contract_version'      => OPENSEO_WP_COMPANION_CONTRACT_VERSION,
			'active_seo_plugin'     => $plugin,
			'active_seo_version'    => $version,
			'fields'                => $fields,
			'effective_head_status' => $status,
			'rendered_head_summary' => $summary,
			'unsupported_fields'    => $unsupported,
			'untrusted_fields'      => array_merge( self::FIELDS, array( 'rendered_head_summary.title' ) ),
			'warnings'              => $warnings,
		);
	}
}
