<?php
/**
 * Durable idempotency receipt storage for OpenSEO draft-write operations.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Receipt_Store {
	/** @var array<string, array<string, mixed>>|null */
	private static ?array $memory_rows = null;

	public static function use_memory_store( bool $enabled ): void {
		self::$memory_rows = $enabled ? array() : null;
	}

	public static function reset_memory_store(): void {
		if ( null !== self::$memory_rows ) {
			self::$memory_rows = array();
		}
	}

	public static function table_name(): string {
		global $wpdb;
		return $wpdb->prefix . 'openseo_mcp_receipts';
	}

	public static function install_table(): void {
		if ( null !== self::$memory_rows ) {
			return;
		}

		global $wpdb;
		if ( ! isset( $wpdb ) || ! is_object( $wpdb ) ) {
			return;
		}

		$table   = self::table_name();
		$charset = method_exists( $wpdb, 'get_charset_collate' ) ? $wpdb->get_charset_collate() : '';
		$sql     = "CREATE TABLE {$table} (
			id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
			blog_id bigint(20) unsigned NOT NULL DEFAULT 1,
			idempotency_key varchar(128) NOT NULL,
			actor_user_id bigint(20) unsigned NOT NULL,
			ability_slug varchar(120) NOT NULL,
			target_post_id bigint(20) unsigned NULL,
			result_post_id bigint(20) unsigned NULL,
			payload_hash char(64) NOT NULL,
			status varchar(24) NOT NULL,
			before_concurrency_token char(64) NULL,
			after_concurrency_token char(64) NULL,
			error_code varchar(64) NULL,
			receipt_json longtext NULL,
			created_at datetime NOT NULL,
			completed_at datetime NULL,
			PRIMARY KEY  (id),
			UNIQUE KEY openseo_receipt_key (blog_id, idempotency_key),
			KEY openseo_receipt_actor_created (blog_id, actor_user_id, created_at)
		) {$charset};";

		if ( ! function_exists( 'dbDelta' ) && defined( 'ABSPATH' ) && file_exists( ABSPATH . 'wp-admin/includes/upgrade.php' ) ) {
			require_once ABSPATH . 'wp-admin/includes/upgrade.php';
		}

		if ( function_exists( 'dbDelta' ) ) {
			dbDelta( $sql );
		}
	}

	public static function drop_table(): void {
		if ( null !== self::$memory_rows ) {
			self::$memory_rows = array();
			return;
		}

		global $wpdb;
		if ( ! isset( $wpdb ) || ! is_object( $wpdb ) ) {
			return;
		}

		$table = self::table_name();
		// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared -- Table name derives from $wpdb->prefix.
		$wpdb->query( "DROP TABLE IF EXISTS {$table}" );
	}

	public static function is_valid_key( string $key ): bool {
		return 1 === preg_match( '~\A[A-Za-z0-9._:-]{16,128}\z~', $key );
	}

	/**
	 * Atomically claim an idempotency key before performing a WordPress mutation.
	 *
	 * @return array{state: 'claimed', receipt: array<string, mixed>}|array{state: 'replay', receipt: array<string, mixed>}|\WP_Error
	 */
	public static function claim(
		string $idempotency_key,
		int $actor_user_id,
		string $ability_slug,
		?int $target_post_id,
		string $payload_hash,
		?string $before_token = null
	): array|\WP_Error {
		if ( ! self::is_valid_key( $idempotency_key ) ) {
			return new \WP_Error(
				'openseo_invalid_input',
				__( 'Provide a valid idempotency key (16–128 alphanumeric, dot, dash, underscore, or colon characters).', 'openseo-wordpress-companion' ),
				array( 'status' => 400 )
			);
		}

		$blog_id = function_exists( 'get_current_blog_id' ) ? (int) get_current_blog_id() : 1;
		$now     = gmdate( 'Y-m-d H:i:s' );

		$row = array(
			'blog_id'                  => $blog_id,
			'idempotency_key'          => $idempotency_key,
			'actor_user_id'            => $actor_user_id,
			'ability_slug'             => $ability_slug,
			'target_post_id'           => $target_post_id,
			'result_post_id'           => null,
			'payload_hash'             => $payload_hash,
			'status'                   => 'in_progress',
			'before_concurrency_token' => $before_token,
			'after_concurrency_token'  => null,
			'error_code'               => null,
			'receipt_json'             => null,
			'created_at'               => $now,
			'completed_at'             => null,
		);

		if ( null !== self::$memory_rows ) {
			$compound = $blog_id . ':' . $idempotency_key;
			if ( isset( self::$memory_rows[ $compound ] ) ) {
				return self::resolve_existing( self::$memory_rows[ $compound ], $actor_user_id, $ability_slug, $target_post_id, $payload_hash );
			}
			$row['id']                      = count( self::$memory_rows ) + 1;
			self::$memory_rows[ $compound ] = $row;
			return array( 'state' => 'claimed', 'receipt' => self::format_row( $row ) );
		}

		global $wpdb;
		$table          = self::table_name();
		$prev_suppress  = method_exists( $wpdb, 'suppress_errors' ) ? $wpdb->suppress_errors( true ) : false;
		$inserted       = $wpdb->insert(
			$table,
			$row,
			array( '%d', '%s', '%d', '%s', '%d', '%d', '%s', '%s', '%s', '%s', '%s', '%s', '%s', '%s' )
		);
		$insert_id      = (int) ( $wpdb->insert_id ?? 0 );
		if ( method_exists( $wpdb, 'suppress_errors' ) ) {
			$wpdb->suppress_errors( $prev_suppress );
		}

		if ( false !== $inserted && $insert_id > 0 ) {
			$row['id'] = $insert_id;
			return array( 'state' => 'claimed', 'receipt' => self::format_row( $row ) );
		}

		$existing = self::fetch_raw( $blog_id, $idempotency_key );
		if ( null !== $existing ) {
			return self::resolve_existing( $existing, $actor_user_id, $ability_slug, $target_post_id, $payload_hash );
		}

		return new \WP_Error(
			'openseo_receipt_storage_error',
			__( 'Could not record the operation receipt.', 'openseo-wordpress-companion' ),
			array( 'status' => 500 )
		);
	}

	/**
	 * @param array<string, mixed> $existing
	 * @return array{state: 'replay', receipt: array<string, mixed>}|\WP_Error
	 */
	private static function resolve_existing(
		array $existing,
		int $actor_user_id,
		string $ability_slug,
		?int $target_post_id,
		string $payload_hash
	): array|\WP_Error {
		$existing_target = isset( $existing['target_post_id'] ) && null !== $existing['target_post_id']
			? (int) $existing['target_post_id']
			: null;
		if ( (int) $existing['actor_user_id'] !== $actor_user_id
			|| (string) $existing['ability_slug'] !== $ability_slug
			|| $existing_target !== $target_post_id
			|| ! hash_equals( (string) $existing['payload_hash'], $payload_hash )
		) {
			return new \WP_Error(
				'openseo_idempotency_conflict',
				__( 'This idempotency key was already used for a different operation or payload.', 'openseo-wordpress-companion' ),
				array( 'status' => 409 )
			);
		}

		if ( 'in_progress' === (string) $existing['status'] ) {
			return new \WP_Error(
				'openseo_operation_in_progress',
				__( 'An operation with this idempotency key is currently in progress.', 'openseo-wordpress-companion' ),
				array( 'status' => 409 )
			);
		}

		return array( 'state' => 'replay', 'receipt' => self::format_row( $existing ) );
	}

	/**
	 * @param array<string, mixed> $receipt_data
	 */
	public static function complete_success(
		string $idempotency_key,
		?int $result_post_id,
		?string $after_token,
		array $receipt_data
	): void {
		$now     = gmdate( 'Y-m-d H:i:s' );
		$encoded = wp_json_encode( $receipt_data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES );
		$blog_id = function_exists( 'get_current_blog_id' ) ? (int) get_current_blog_id() : 1;

		if ( null !== self::$memory_rows ) {
			$compound = $blog_id . ':' . $idempotency_key;
			if ( isset( self::$memory_rows[ $compound ] ) ) {
				self::$memory_rows[ $compound ]['status']                  = 'succeeded';
				self::$memory_rows[ $compound ]['result_post_id']          = $result_post_id;
				self::$memory_rows[ $compound ]['after_concurrency_token'] = $after_token;
				self::$memory_rows[ $compound ]['receipt_json']            = is_string( $encoded ) ? $encoded : null;
				self::$memory_rows[ $compound ]['completed_at']            = $now;
			}
			return;
		}

		global $wpdb;
		$wpdb->update(
			self::table_name(),
			array(
				'status'                  => 'succeeded',
				'result_post_id'          => $result_post_id,
				'after_concurrency_token' => $after_token,
				'error_code'              => null,
				'receipt_json'            => is_string( $encoded ) ? $encoded : null,
				'completed_at'            => $now,
			),
			array(
				'blog_id'         => $blog_id,
				'idempotency_key' => $idempotency_key,
			),
			array( '%s', '%d', '%s', '%s', '%s', '%s' ),
			array( '%d', '%s' )
		);
	}

	/**
	 * @param array<string, mixed>|null $receipt_data
	 */
	public static function complete_failure(
		string $idempotency_key,
		string $error_code,
		?array $receipt_data = null
	): void {
		$now     = gmdate( 'Y-m-d H:i:s' );
		$encoded = null !== $receipt_data ? wp_json_encode( $receipt_data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES ) : null;
		$blog_id = function_exists( 'get_current_blog_id' ) ? (int) get_current_blog_id() : 1;

		if ( null !== self::$memory_rows ) {
			$compound = $blog_id . ':' . $idempotency_key;
			if ( isset( self::$memory_rows[ $compound ] ) ) {
				self::$memory_rows[ $compound ]['status']       = 'failed';
				self::$memory_rows[ $compound ]['error_code']   = $error_code;
				self::$memory_rows[ $compound ]['receipt_json'] = is_string( $encoded ) ? $encoded : null;
				self::$memory_rows[ $compound ]['completed_at'] = $now;
			}
			return;
		}

		global $wpdb;
		$wpdb->update(
			self::table_name(),
			array(
				'status'       => 'failed',
				'error_code'   => $error_code,
				'receipt_json' => is_string( $encoded ) ? $encoded : null,
				'completed_at' => $now,
			),
			array(
				'blog_id'         => $blog_id,
				'idempotency_key' => $idempotency_key,
			),
			array( '%s', '%s', '%s', '%s' ),
			array( '%d', '%s' )
		);
	}

	/**
	 * @return array<string, mixed>|null
	 */
	public static function get_by_key_for_actor( string $idempotency_key, int $actor_user_id ): ?array {
		if ( ! self::is_valid_key( $idempotency_key ) ) {
			return null;
		}

		$blog_id = function_exists( 'get_current_blog_id' ) ? (int) get_current_blog_id() : 1;
		$row     = self::fetch_raw( $blog_id, $idempotency_key );
		if ( null === $row || (int) $row['actor_user_id'] !== $actor_user_id ) {
			return null;
		}

		return self::format_row( $row );
	}

	/**
	 * @return list<array<string, mixed>>
	 */
	public static function list_for_actor( int $actor_user_id, int $page = 1, int $per_page = 20 ): array {
		$page     = max( 1, $page );
		$per_page = min( max( 1, $per_page ), 50 );
		$offset   = ( $page - 1 ) * $per_page;
		$blog_id  = function_exists( 'get_current_blog_id' ) ? (int) get_current_blog_id() : 1;

		if ( null !== self::$memory_rows ) {
			$filtered = array_values(
				array_filter(
					self::$memory_rows,
					static fn( array $row ): bool => (int) $row['blog_id'] === $blog_id && (int) $row['actor_user_id'] === $actor_user_id
				)
			);
			usort( $filtered, static fn( array $a, array $b ): int => (int) $b['id'] <=> (int) $a['id'] );
			return array_map( array( self::class, 'format_row' ), array_slice( $filtered, $offset, $per_page ) );
		}

		global $wpdb;
		$table = self::table_name();
		// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared -- Table name derives from $wpdb->prefix.
		$rows = $wpdb->get_results(
			$wpdb->prepare(
				"SELECT * FROM {$table} WHERE blog_id = %d AND actor_user_id = %d ORDER BY id DESC LIMIT %d OFFSET %d",
				$blog_id,
				$actor_user_id,
				$per_page,
				$offset
			),
			ARRAY_A
		);

		return is_array( $rows ) ? array_map( array( self::class, 'format_row' ), $rows ) : array();
	}

	/**
	 * @return array<string, mixed>|null
	 */
	private static function fetch_raw( int $blog_id, string $idempotency_key ): ?array {
		if ( null !== self::$memory_rows ) {
			return self::$memory_rows[ $blog_id . ':' . $idempotency_key ] ?? null;
		}

		global $wpdb;
		$table = self::table_name();
		// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared -- Table name derives from $wpdb->prefix.
		$row = $wpdb->get_row(
			$wpdb->prepare(
				"SELECT * FROM {$table} WHERE blog_id = %d AND idempotency_key = %s LIMIT 1",
				$blog_id,
				$idempotency_key
			),
			ARRAY_A
		);

		return is_array( $row ) ? $row : null;
	}

	/**
	 * @param array<string, mixed> $row
	 * @return array<string, mixed>
	 */
	private static function format_row( array $row ): array {
		$decoded = null;
		if ( is_string( $row['receipt_json'] ?? null ) && '' !== $row['receipt_json'] ) {
			$parsed  = json_decode( $row['receipt_json'], true );
			$decoded = is_array( $parsed ) ? $parsed : null;
		}

		return array(
			'receipt_id'               => (int) ( $row['id'] ?? 0 ),
			'blog_id'                  => (int) ( $row['blog_id'] ?? 1 ),
			'idempotency_key'          => (string) ( $row['idempotency_key'] ?? '' ),
			'actor_user_id'            => (int) ( $row['actor_user_id'] ?? 0 ),
			'ability_slug'             => (string) ( $row['ability_slug'] ?? '' ),
			'target_post_id'           => isset( $row['target_post_id'] ) && null !== $row['target_post_id'] && (int) $row['target_post_id'] > 0 ? (int) $row['target_post_id'] : null,
			'result_post_id'           => isset( $row['result_post_id'] ) && null !== $row['result_post_id'] && (int) $row['result_post_id'] > 0 ? (int) $row['result_post_id'] : null,
			'payload_hash'             => (string) ( $row['payload_hash'] ?? '' ),
			'status'                   => (string) ( $row['status'] ?? 'in_progress' ),
			'before_concurrency_token' => isset( $row['before_concurrency_token'] ) && is_string( $row['before_concurrency_token'] ) ? $row['before_concurrency_token'] : null,
			'after_concurrency_token'  => isset( $row['after_concurrency_token'] ) && is_string( $row['after_concurrency_token'] ) ? $row['after_concurrency_token'] : null,
			'error_code'               => isset( $row['error_code'] ) && is_string( $row['error_code'] ) ? $row['error_code'] : null,
			'receipt'                  => $decoded,
			'created_at'               => (string) ( $row['created_at'] ?? '' ),
			'completed_at'             => isset( $row['completed_at'] ) && is_string( $row['completed_at'] ) ? $row['completed_at'] : null,
		);
	}
}
