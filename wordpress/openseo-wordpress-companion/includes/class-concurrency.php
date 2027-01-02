<?php
/**
 * Deterministic concurrency token calculation and advisory locking for drafts.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Concurrency {
	/**
	 * Compute a deterministic SHA-256 token covering post content, status,
	 * author, taxonomies, featured media, SEO overrides, and builder ownership.
	 *
	 * @return array<string, mixed>
	 */
	public static function snapshot( object $post ): array {
		$id        = (int) $post->ID;
		$featured  = function_exists( 'get_post_thumbnail_id' ) ? (int) get_post_thumbnail_id( $id ) : 0;
		$cat_ids   = self::sorted_term_ids( $id, 'category' );
		$tag_ids   = self::sorted_term_ids( $id, 'post_tag' );
		$seo       = Seo_Adapter_Manager::inspect_post( $post, false );
		$builder   = Builder_Inspector::inspect_post( $post );

		$content_canonical = self::canonical_json(
			array(
				'post_id'           => $id,
				'post_type'         => (string) ( $post->post_type ?? '' ),
				'post_status'       => (string) ( $post->post_status ?? '' ),
				'post_author'       => (int) ( $post->post_author ?? 0 ),
				'post_title'        => (string) ( $post->post_title ?? '' ),
				'post_content'      => (string) ( $post->post_content ?? '' ),
				'post_excerpt'      => (string) ( $post->post_excerpt ?? '' ),
				'post_name'         => (string) ( $post->post_name ?? '' ),
				'featured_media_id' => $featured,
			)
		);

		$taxonomies_canonical = self::canonical_json(
			array(
				'category_ids' => $cat_ids,
				'tag_ids'      => $tag_ids,
			)
		);

		$seo_fields = array();
		foreach ( Seo_Adapter_Manager::FIELDS as $field ) {
			$entry                = $seo['fields'][ $field ] ?? null;
			$seo_fields[ $field ] = array(
				'source' => is_array( $entry ) ? (string) ( $entry['source'] ?? '' ) : '',
				'value'  => is_array( $entry ) ? ( $entry['value'] ?? null ) : null,
			);
		}
		ksort( $seo_fields );
		$seo_canonical = self::canonical_json(
			array(
				'active_seo_plugin' => (string) ( $seo['active_seo_plugin'] ?? '' ),
				'fields'            => $seo_fields,
			)
		);

		$builder_canonical = self::canonical_json(
			array(
				'builder'                       => (string) ( $builder['builder'] ?? 'unknown' ),
				'is_elementor_managed'          => (bool) ( $builder['is_elementor_managed'] ?? false ),
				'elementor_edit_mode'           => $builder['elementor']['edit_mode'] ?? null,
				'elementor_has_data'            => (bool) ( $builder['elementor']['has_data'] ?? false ),
				'safe_for_generic_content_edit' => (bool) ( $builder['safe_for_generic_content_edit'] ?? false ),
			)
		);

		$token = hash(
			'sha256',
			self::canonical_json(
				array(
					'content_sha256'    => hash( 'sha256', $content_canonical ),
					'taxonomies_sha256' => hash( 'sha256', $taxonomies_canonical ),
					'seo_sha256'        => hash( 'sha256', $seo_canonical ),
					'builder_sha256'    => hash( 'sha256', $builder_canonical ),
				)
			)
		);

		$revisions          = function_exists( 'wp_get_post_revisions' ) ? wp_get_post_revisions( $id, array( 'posts_per_page' => 1, 'fields' => 'ids' ) ) : array();
		$latest_revision_id = is_array( $revisions ) && ! empty( $revisions ) ? (int) reset( $revisions ) : null;

		return array(
			'post_id'            => $id,
			'post_type'          => (string) ( $post->post_type ?? '' ),
			'post_status'        => (string) ( $post->post_status ?? '' ),
			'post_author'        => (int) ( $post->post_author ?? 0 ),
			'post_modified_gmt'  => (string) ( $post->post_modified_gmt ?? '' ),
			'latest_revision_id' => $latest_revision_id,
			'builder'            => $builder,
			'content_sha256'     => hash( 'sha256', $content_canonical ),
			'taxonomies_sha256'  => hash( 'sha256', $taxonomies_canonical ),
			'seo_sha256'         => hash( 'sha256', $seo_canonical ),
			'builder_sha256'     => hash( 'sha256', $builder_canonical ),
			'concurrency_token'  => $token,
		);
	}

	public static function compute_token( object $post ): string {
		return (string) self::snapshot( $post )['concurrency_token'];
	}

	/**
	 * Execute a mutation callback while holding a short MySQL advisory lock per post.
	 *
	 * Note: Native WordPress editors do not acquire this lock, so the callback MUST
	 * re-read the post and verify the concurrency token after acquiring the lock.
	 *
	 * @template T
	 * @param callable(): T $callback
	 * @return T|\WP_Error
	 */
	public static function with_post_lock( int $post_id, callable $callback, int $timeout_seconds = 5 ): mixed {
		global $wpdb;
		if ( ! isset( $wpdb ) || ! is_object( $wpdb ) || ! method_exists( $wpdb, 'get_var' ) ) {
			return $callback();
		}

		$blog_id   = function_exists( 'get_current_blog_id' ) ? (int) get_current_blog_id() : 1;
		$lock_name = sprintf( 'openseo_draft_%d_%d', $blog_id, $post_id );
		$acquired  = $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, %d)', $lock_name, $timeout_seconds ) );
		if ( 1 !== (int) $acquired ) {
			return new \WP_Error(
				'openseo_lock_timeout',
				__( 'Another OpenSEO operation is currently updating this draft. Retry after verifying state.', 'openseo-wordpress-companion' ),
				array( 'status' => 409 )
			);
		}

		try {
			return $callback();
		} finally {
			$wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock_name ) );
		}
	}

	public static function canonical_json( mixed $value ): string {
		$normalized = self::sort_keys( $value );
		$encoded    = function_exists( 'wp_json_encode' )
			? wp_json_encode( $normalized, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES )
			: json_encode( $normalized, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES );
		return is_string( $encoded ) ? $encoded : '';
	}

	private static function sort_keys( mixed $value ): mixed {
		if ( ! is_array( $value ) ) {
			return $value;
		}
		if ( array_is_list( $value ) ) {
			return array_map( array( self::class, 'sort_keys' ), $value );
		}
		ksort( $value );
		foreach ( $value as $k => $v ) {
			$value[ $k ] = self::sort_keys( $v );
		}
		return $value;
	}

	/** @return list<int> */
	private static function sorted_term_ids( int $post_id, string $taxonomy ): array {
		if ( ! function_exists( 'get_the_terms' ) ) {
			return array();
		}
		$terms = get_the_terms( $post_id, $taxonomy );
		if ( ! is_array( $terms ) ) {
			return array();
		}
		$ids = array();
		foreach ( $terms as $term ) {
			if ( is_object( $term ) && isset( $term->term_id ) ) {
				$ids[] = (int) $term->term_id;
			}
		}
		sort( $ids );
		return array_values( array_unique( $ids ) );
	}
}
