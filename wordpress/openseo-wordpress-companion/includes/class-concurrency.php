<?php
/**
 * Deterministic concurrency token calculation, InnoDB transactional row/gap
 * locking, advisory locking, and native editor-lock checks for drafts.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Concurrency {
	/** @var array<string, bool> */
	private static array $innodb_verified = array();

	/** @var bool|null Optional test override for storage engine checks. */
	private static ?bool $test_transactional_storage_override = null;

	public static function set_test_transactional_storage_override( ?bool $value ): void {
		self::$test_transactional_storage_override = $value;
		self::$innodb_verified                     = array();
	}

	/**
	 * Compute a deterministic SHA-256 token covering post content, status,
	 * author, taxonomies, featured media, SEO overrides, and builder ownership.
	 *
	 * @return array<string, mixed>
	 */
	public static function snapshot( object $post ): array {
		$id       = (int) $post->ID;
		$featured = function_exists( 'get_post_thumbnail_id' ) ? (int) get_post_thumbnail_id( $id ) : 0;
		$cat_ids  = self::sorted_term_ids( $id, 'category' );
		$tag_ids  = self::sorted_term_ids( $id, 'post_tag' );
		$seo      = Seo_Adapter_Manager::inspect_post( $post, false );
		$builder  = Builder_Inspector::inspect_post( $post );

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
		$editor_lock        = self::inspect_native_editor_lock( $id );

		return array(
			'post_id'                   => $id,
			'post_type'                 => (string) ( $post->post_type ?? '' ),
			'post_status'               => (string) ( $post->post_status ?? '' ),
			'post_author'               => (int) ( $post->post_author ?? 0 ),
			'post_modified_gmt'         => (string) ( $post->post_modified_gmt ?? '' ),
			'latest_revision_id'        => $latest_revision_id,
			'native_editor_lock_active' => $editor_lock['active'],
			'builder'                   => $builder,
			'content_sha256'            => hash( 'sha256', $content_canonical ),
			'taxonomies_sha256'         => hash( 'sha256', $taxonomies_canonical ),
			'seo_sha256'                => hash( 'sha256', $seo_canonical ),
			'builder_sha256'            => hash( 'sha256', $builder_canonical ),
			'concurrency_token'         => $token,
		);
	}

	public static function compute_token( object $post ): string {
		return (string) self::snapshot( $post )['concurrency_token'];
	}

	/**
	 * Verify WordPress's core content/meta/taxonomy tables use a transactional engine (InnoDB).
	 * Fails closed if any participating table is non-transactional (e.g., MyISAM).
	 */
	public static function assert_transactional_storage(): bool|\WP_Error {
		if ( null !== self::$test_transactional_storage_override ) {
			if ( ! self::$test_transactional_storage_override ) {
				return new \WP_Error(
					'openseo_non_transactional_storage',
					__( 'WordPress draft mutations require InnoDB transactional storage for posts, postmeta, and term_relationships.', 'openseo-wordpress-companion' ),
					array( 'status' => 409 )
				);
			}
			return true;
		}

		global $wpdb;
		if ( ! isset( $wpdb ) || ! is_object( $wpdb ) || ! method_exists( $wpdb, 'get_var' ) || ! method_exists( $wpdb, 'get_results' ) ) {
			return true;
		}

		$blog_id   = function_exists( 'get_current_blog_id' ) ? (int) get_current_blog_id() : 1;
		$cache_key = $blog_id . ':' . (string) ( $wpdb->prefix ?? '' );
		if ( ! empty( self::$innodb_verified[ $cache_key ] ) ) {
			return true;
		}

		$required_tables = array_filter(
			array(
				$wpdb->posts ?? null,
				$wpdb->postmeta ?? null,
				$wpdb->term_relationships ?? null,
			),
			'is_string'
		);
		if ( count( $required_tables ) < 3 ) {
			return true;
		}

		foreach ( $required_tables as $table ) {
			$engine = $wpdb->get_var(
				$wpdb->prepare(
					'SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s LIMIT 1',
					$table
				)
			);
			if ( ! is_string( $engine ) || 'innodb' !== strtolower( trim( $engine ) ) ) {
				return new \WP_Error(
					'openseo_non_transactional_storage',
					sprintf(
						/* translators: 1: table name, 2: storage engine */
						__( 'Table %1$s uses non-transactional storage engine (%2$s). OpenSEO draft mutations require InnoDB.', 'openseo-wordpress-companion' ),
						$table,
						is_string( $engine ) && '' !== $engine ? $engine : 'unknown'
					),
					array( 'status' => 409 )
				);
			}
		}

		self::$innodb_verified[ $cache_key ] = true;
		return true;
	}

	/**
	 * Inspect WordPress's native `_edit_lock` postmeta (written by WP Admin Block & Classic editors).
	 *
	 * @return array{active: bool, user_id: int|null, locked_at: int|null}
	 */
	public static function inspect_native_editor_lock( int $post_id ): array {
		$raw = function_exists( 'get_post_meta' ) ? get_post_meta( $post_id, '_edit_lock', true ) : '';
		if ( ! is_string( $raw ) || '' === trim( $raw ) ) {
			return array( 'active' => false, 'user_id' => null, 'locked_at' => null );
		}

		$parts = explode( ':', trim( $raw ) );
		if ( count( $parts ) !== 2 ) {
			return array( 'active' => false, 'user_id' => null, 'locked_at' => null );
		}

		$locked_at = (int) $parts[0];
		$lock_user = (int) $parts[1];
		$window    = function_exists( 'apply_filters' ) ? (int) apply_filters( 'wp_check_post_lock_window', 150 ) : 150;
		$now       = time();
		$actor_id  = function_exists( 'get_current_user_id' ) ? (int) get_current_user_id() : 0;
		$is_active = $locked_at > 0 && $lock_user > 0 && $lock_user !== $actor_id && ( $locked_at + $window ) > $now;

		return array(
			'active'    => $is_active,
			'user_id'   => $lock_user > 0 ? $lock_user : null,
			'locked_at' => $locked_at > 0 ? $locked_at : null,
		);
	}

	/**
	 * Fail closed if another WordPress user actively holds `_edit_lock` on the draft.
	 */
	public static function assert_no_native_editor_lock( int $post_id ): bool|\WP_Error {
		$lock = self::inspect_native_editor_lock( $post_id );
		if ( $lock['active'] ) {
			return new \WP_Error(
				'openseo_editor_lock_active',
				__( 'A WordPress editor currently holds an active edit lock on this draft. Wait until they finish, refresh state, and re-approve.', 'openseo-wordpress-companion' ),
				array( 'status' => 409 )
			);
		}
		return true;
	}

	/**
	 * Flush all WordPress in-process caches for a post so subsequent reads see
	 * the exact rows locked inside the current InnoDB transaction.
	 */
	public static function flush_post_caches( int $post_id ): void {
		if ( function_exists( 'clean_post_cache' ) ) {
			clean_post_cache( $post_id );
		}
		if ( function_exists( 'wp_cache_delete' ) ) {
			wp_cache_delete( $post_id, 'posts' );
			wp_cache_delete( $post_id, 'post_meta' );
			wp_cache_delete( $post_id, 'category_relationships' );
			wp_cache_delete( $post_id, 'post_tag_relationships' );
		}
	}

	/**
	 * Execute a draft mutation inside an atomic protection boundary:
	 * 1. Per-post MySQL advisory lock (serializes concurrent OpenSEO operations).
	 * 2. InnoDB engine verification (fails closed on MyISAM/non-transactional tables).
	 * 3. Explicit SQL transaction (`START TRANSACTION`) with `FOR UPDATE` row + gap locks
	 *    on `posts`, `postmeta`, and `term_relationships` — physically blocking concurrent
	 *    native WP Admin / REST / WP-CLI writes between validation and mutation.
	 * 4. Post-lock WordPress cache flush so validation reads committed locked rows.
	 * 5. Active native WordPress `_edit_lock` check.
	 * 6. Rollback on any `\WP_Error` or `\Throwable`; optional post-commit hooks
	 *    (e.g., `save_post`) run strictly after `COMMIT` to avoid implicit commits/deadlocks.
	 *
	 * @template T
	 * @param callable(callable(callable(): void): void): T $callback Receives `$defer_post_commit(fn)`.
	 * @return T|\WP_Error
	 */
	public static function with_atomic_post_transaction( int $post_id, callable $callback, int $timeout_seconds = 5 ): mixed {
		global $wpdb;
		$has_wpdb = isset( $wpdb ) && is_object( $wpdb ) && method_exists( $wpdb, 'get_var' ) && method_exists( $wpdb, 'query' );

		$post_commit_hooks = array();
		$defer             = static function ( callable $hook ) use ( &$post_commit_hooks ): void {
			$post_commit_hooks[] = $hook;
		};

		if ( ! $has_wpdb ) {
			$storage_ok = self::assert_transactional_storage();
			if ( true !== $storage_ok ) {
				return $storage_ok;
			}
			self::flush_post_caches( $post_id );
			$lock_ok = self::assert_no_native_editor_lock( $post_id );
			if ( true !== $lock_ok ) {
				return $lock_ok;
			}
			$result = $callback( $defer );
			if ( ! ( $result instanceof \WP_Error ) ) {
				foreach ( $post_commit_hooks as $hook ) {
					$hook();
				}
			}
			return $result;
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

		$in_tx     = false;
		$committed = false;
		try {
			$storage_ok = self::assert_transactional_storage();
			if ( true !== $storage_ok ) {
				return $storage_ok;
			}

			if ( false === $wpdb->query( 'START TRANSACTION' ) ) {
				return new \WP_Error(
					'openseo_transaction_failed',
					__( 'Could not start an atomic database transaction for this draft mutation.', 'openseo-wordpress-companion' ),
					array( 'status' => 500 )
				);
			}
			$in_tx = true;

			// Acquire InnoDB row + gap locks across all state tables forming concurrency_token.
			$prev_suppress = method_exists( $wpdb, 'suppress_errors' ) ? $wpdb->suppress_errors( true ) : false;
			try {
				$wpdb->last_error = '';
				$wpdb->get_results( $wpdb->prepare( "SELECT ID, post_status, post_modified_gmt FROM {$wpdb->posts} WHERE ID = %d FOR UPDATE", $post_id ) );
				if ( '' !== (string) ( $wpdb->last_error ?? '' ) ) {
					return self::lock_contention_error();
				}
				$wpdb->get_results( $wpdb->prepare( "SELECT meta_id FROM {$wpdb->postmeta} WHERE post_id = %d FOR UPDATE", $post_id ) );
				if ( '' !== (string) ( $wpdb->last_error ?? '' ) ) {
					return self::lock_contention_error();
				}
				$wpdb->get_results( $wpdb->prepare( "SELECT object_id FROM {$wpdb->term_relationships} WHERE object_id = %d FOR UPDATE", $post_id ) );
				if ( '' !== (string) ( $wpdb->last_error ?? '' ) ) {
					return self::lock_contention_error();
				}
			} finally {
				if ( method_exists( $wpdb, 'suppress_errors' ) ) {
					$wpdb->suppress_errors( $prev_suppress );
				}
			}

			self::flush_post_caches( $post_id );

			$editor_lock_ok = self::assert_no_native_editor_lock( $post_id );
			if ( true !== $editor_lock_ok ) {
				return $editor_lock_ok;
			}

			$result = $callback( $defer );
			if ( $result instanceof \WP_Error ) {
				return $result;
			}

			if ( false === $wpdb->query( 'COMMIT' ) ) {
				return new \WP_Error(
					'openseo_transaction_failed',
					__( 'Failed to commit atomic draft mutation transaction.', 'openseo-wordpress-companion' ),
					array( 'status' => 500 )
				);
			}
			$in_tx     = false;
			$committed = true;

			foreach ( $post_commit_hooks as $hook ) {
				$hook();
			}

			return $result;
		} finally {
			if ( $in_tx ) {
				$wpdb->query( 'ROLLBACK' );
			}
			if ( ! $committed ) {
				self::flush_post_caches( $post_id );
			}
			$wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock_name ) );
		}
	}

	/**
	 * Backwards-compatible wrapper delegating to `with_atomic_post_transaction`.
	 *
	 * @template T
	 * @param callable(): T $callback
	 * @return T|\WP_Error
	 */
	public static function with_post_lock( int $post_id, callable $callback, int $timeout_seconds = 5 ): mixed {
		return self::with_atomic_post_transaction(
			$post_id,
			static fn() => $callback(),
			$timeout_seconds
		);
	}

	private static function lock_contention_error(): \WP_Error {
		return new \WP_Error(
			'openseo_lock_timeout',
			__( 'A concurrent WordPress database edit is currently modifying this draft. Retry after verifying state.', 'openseo-wordpress-companion' ),
			array( 'status' => 409 )
		);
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
