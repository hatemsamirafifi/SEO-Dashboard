<?php

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Seo_Adapter_Manager {
	public const FIELDS = array(
		'seo_title', 'meta_description', 'canonical_url', 'robots', 'focus_keyword',
		'og_title', 'og_description', 'og_image', 'twitter_title', 'twitter_description', 'structured_data_summary',
	);

	public const WRITABLE_FIELDS = array(
		'seo_title', 'meta_description', 'focus_keyword', 'canonical_url', 'robots',
		'og_title', 'og_description', 'og_image', 'twitter_title', 'twitter_description',
	);

	public const HIGH_IMPACT_FIELDS = array( 'canonical_url', 'robots' );

	public static function detect_plugins(): array {
		$elementor = Builder_Inspector::detect_installed_builders()['elementor'];
		return array(
			self::plugin( 'wordpress-seo', 'seo', 'Yoast SEO', 'WPSEO_VERSION', 'supported_draft_write' ),
			self::plugin( 'seo-by-rank-math', 'seo', 'Rank Math', 'RANK_MATH_VERSION', 'supported_draft_write', class_exists( '\RankMath' ) ),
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

	public static function active_write_plugin(): ?string {
		$active = array_column(
			array_filter( self::detect_plugins(), static fn( array $entry ): bool => 'seo' === $entry['plugin_kind'] && $entry['active'] ),
			null,
			'plugin_slug'
		);
		if ( isset( $active['wordpress-seo'] ) ) {
			return 'wordpress-seo';
		}
		if ( isset( $active['seo-by-rank-math'] ) ) {
			return 'seo-by-rank-math';
		}
		return null;
	}

	/**
	 * Validate a typed draft SEO metadata patch before any mutation runs.
	 *
	 * @param array<string, mixed> $patch
	 * @return array<string, array{action: string, value?: mixed}>|\WP_Error
	 */
	public static function validate_patch( string $seo_plugin, array $patch ): array|\WP_Error {
		if ( empty( $patch ) ) {
			return new \WP_Error( 'openseo_invalid_input', __( 'Provide at least one SEO field change.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
		}

		$active = self::active_write_plugin();
		if ( null === $active ) {
			return new \WP_Error( 'openseo_seo_plugin_unavailable', __( 'No supported SEO plugin (Yoast SEO or Rank Math) is active.', 'openseo-wordpress-companion' ), array( 'status' => 409 ) );
		}
		if ( $seo_plugin !== $active ) {
			return new \WP_Error( 'openseo_seo_plugin_mismatch', __( 'Requested SEO plugin does not match the active SEO plugin on this site.', 'openseo-wordpress-companion' ), array( 'status' => 409 ) );
		}

		$normalized = array();
		foreach ( $patch as $field => $op ) {
			if ( ! is_string( $field ) || ! in_array( $field, self::WRITABLE_FIELDS, true ) ) {
				return new \WP_Error(
					'openseo_unsupported_seo_field',
					sprintf( /* translators: %s: field name */ __( 'SEO metadata field "%s" is not writable.', 'openseo-wordpress-companion' ), (string) $field ),
					array( 'status' => 400 )
				);
			}
			if ( ! is_array( $op ) || ! isset( $op['action'] ) || ! in_array( $op['action'], array( 'set', 'clear' ), true ) ) {
				return new \WP_Error( 'openseo_invalid_input', __( 'Each SEO field patch must specify action "set" or "clear".', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
			}
			if ( 'clear' === $op['action'] ) {
				if ( array_key_exists( 'value', $op ) && null !== $op['value'] ) {
					return new \WP_Error( 'openseo_invalid_input', __( 'Clear operations must not include a non-null value.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
				}
				$normalized[ $field ] = array( 'action' => 'clear' );
				continue;
			}
			if ( ! array_key_exists( 'value', $op ) ) {
				return new \WP_Error( 'openseo_invalid_input', __( 'Set operations require a value.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
			}

			if ( 'robots' === $field ) {
				if ( ! is_array( $op['value'] ) || empty( $op['value'] ) || count( $op['value'] ) > 10 ) {
					return new \WP_Error( 'openseo_invalid_input', __( 'Robots value must be a non-empty array of directives.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
				}
				$directives = array();
				foreach ( $op['value'] as $item ) {
					if ( ! is_string( $item ) ) {
						return new \WP_Error( 'openseo_invalid_input', __( 'Robots directives must be strings.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
					}
					$d = strtolower( trim( $item ) );
					if ( ! in_array( $d, RankMath_Adapter::ALLOWED_ROBOTS, true ) ) {
						return new \WP_Error( 'openseo_invalid_input', __( 'Unsupported robots directive.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
					}
					$directives[] = $d;
				}
				$directives = array_values( array_unique( $directives ) );
				if ( 'wordpress-seo' === $active && array_diff( $directives, array( 'index', 'noindex', 'follow', 'nofollow' ) ) ) {
					return new \WP_Error( 'openseo_unsupported_seo_field', __( 'Yoast SEO supports only index, noindex, follow, and nofollow directives.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
				}
				if ( in_array( 'index', $directives, true ) && in_array( 'noindex', $directives, true ) ) {
					return new \WP_Error( 'openseo_invalid_input', __( 'Cannot set both index and noindex.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
				}
				$normalized[ $field ] = array( 'action' => 'set', 'value' => $directives );
				continue;
			}

			$val = $op['value'];
			if ( ! is_string( $val ) ) {
				return new \WP_Error( 'openseo_invalid_input', __( 'SEO text field values must be strings.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
			}
			$val = trim( $val );
			if ( '' === $val || strlen( $val ) > 2000 || 1 === preg_match( '~[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]~', $val ) ) {
				return new \WP_Error( 'openseo_invalid_input', __( 'SEO field value is empty, too long, or contains control characters.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
			}
			if ( in_array( $field, array( 'canonical_url', 'og_image' ), true ) ) {
				$parts = parse_url( $val );
				if ( ! is_array( $parts ) || ! in_array( strtolower( $parts['scheme'] ?? '' ), array( 'http', 'https' ), true )
					|| empty( $parts['host'] ) || isset( $parts['user'] ) || isset( $parts['pass'] )
					|| 1 === preg_match( '~[\s\\\\]~', $val ) ) {
					return new \WP_Error( 'openseo_invalid_input', __( 'URL metadata fields must be valid HTTP(S) URLs without credentials.', 'openseo-wordpress-companion' ), array( 'status' => 400 ) );
				}
			}
			$normalized[ $field ] = array( 'action' => 'set', 'value' => $val );
		}

		return $normalized;
	}

	/**
	 * Patch allowlisted SEO metadata on an authorized draft and verify readback.
	 *
	 * @param array<string, mixed> $patch
	 * @return array<string, mixed>|\WP_Error
	 */
	public static function patch_post( object $post, string $seo_plugin, array $patch, bool $dispatch_save_post = true ): array|\WP_Error {
		$validated = self::validate_patch( $seo_plugin, $patch );
		if ( $validated instanceof \WP_Error ) {
			return $validated;
		}

		$id     = (int) $post->ID;
		$before = self::inspect_post( $post, false );
		$status = 'wordpress-seo' === $seo_plugin
			? Yoast_Adapter::patch_post( $id, $validated, $dispatch_save_post )
			: RankMath_Adapter::patch_post( $id, $validated, $dispatch_save_post );
		if ( $status instanceof \WP_Error ) {
			return $status;
		}

		$after       = self::inspect_post( $post, false );
		$changed     = array();
		$high_impact = array();
		$verified    = true;
		foreach ( $validated as $field => $op ) {
			$after_entry = $after['fields'][ $field ] ?? null;
			$expected    = 'clear' === $op['action'] ? null : $op['value'];
			$actual      = is_array( $after_entry ) ? ( $after_entry['value'] ?? null ) : null;
			if ( 'clear' === $op['action'] ) {
				if ( 'unsupported' !== ( $after_entry['source'] ?? '' ) && 'inherited' !== ( $after_entry['source'] ?? '' ) ) {
					$verified = false;
				}
			} elseif ( $actual !== $expected ) {
				$verified = false;
			}
			$changed[] = $field;
			if ( in_array( $field, self::HIGH_IMPACT_FIELDS, true ) ) {
				$high_impact[] = $field;
			}
		}

		$before_values = $after_values = array();
		foreach ( $changed as $field ) {
			$before_values[ $field ] = $before['fields'][ $field ] ?? null;
			$after_values[ $field ]  = $after['fields'][ $field ] ?? null;
		}

		return array(
			'active_seo_plugin'   => $after['active_seo_plugin'],
			'active_seo_version'  => $after['active_seo_version'],
			'changed_fields'      => $changed,
			'high_impact_changes' => $high_impact,
			'before'              => $before_values,
			'after'               => $after_values,
			'readback_verified'   => $verified,
		);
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
			if ( ! $active && function_exists( 'wp_get_document_title' ) && is_singular()
				&& $id === get_queried_object_id() && 'publish' === $post->post_status && '' === $post->post_password ) {
				$status              = 'available';
				$title               = wp_get_document_title();
				$fields['seo_title'] = self::field( $title, 'effective', 'wp_get_document_title' );
				$summary             = array( 'title' => $title, 'meta_description' => null, 'canonical' => null, 'robots' => null );
				$warnings[]          = 'The summary contains the local WordPress document title only.';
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
