<?php
/**
 * Explicit allowlist for OpenSEO read and draft-write abilities.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Ability_Registry {
	/** @var array<string, callable(string): void> */
	private static array $read_registrars = array();

	/** @var array<string, callable(string): void> */
	private static array $write_registrars = array();

	/**
	 * Queue a read ability exposed on both openseo-read-v1 and openseo-write-v1.
	 */
	public static function register( string $slug, callable $registrar ): void {
		self::assert_valid_slug( $slug );
		self::$read_registrars[ $slug ] = $registrar;
	}

	/**
	 * Queue a draft-write/concurrency/receipt ability exposed ONLY on openseo-write-v1.
	 */
	public static function register_write( string $slug, callable $registrar ): void {
		self::assert_valid_slug( $slug );
		self::$write_registrars[ $slug ] = $registrar;
	}

	private static function assert_valid_slug( string $slug ): void {
		if ( ! str_starts_with( $slug, 'openseo/' ) || ! preg_match( '~\Aopenseo/[a-z0-9-]+\z~', $slug ) ) {
			throw new \InvalidArgumentException( 'OpenSEO abilities must use a valid openseo/ ability name.' );
		}
	}

	/** @return list<string> Read-only ability slugs (openseo-read-v1). */
	public static function get_ability_names(): array {
		return array_keys( self::$read_registrars );
	}

	/** @return list<string> Write-server ability slugs (read + Phase 3 draft-write). */
	public static function get_write_server_ability_names(): array {
		return array_values( array_unique( array_merge( array_keys( self::$read_registrars ), array_keys( self::$write_registrars ) ) ) );
	}

	/** @return list<string> Phase 3 draft-write ability slugs only. */
	public static function get_write_ability_names(): array {
		return array_keys( self::$write_registrars );
	}

	public static function register_category(): void {
		wp_register_ability_category(
			'openseo-read',
			array(
				'label'       => __( 'OpenSEO Read', 'openseo-wordpress-companion' ),
				'description' => __( 'Read-only WordPress abilities for OpenSEO.', 'openseo-wordpress-companion' ),
			)
		);
		wp_register_ability_category(
			'openseo-write',
			array(
				'label'       => __( 'OpenSEO Draft Write', 'openseo-wordpress-companion' ),
				'description' => __( 'Approval-controlled draft-only WordPress abilities for OpenSEO.', 'openseo-wordpress-companion' ),
			)
		);
	}

	public static function register_all(): void {
		foreach ( self::$read_registrars as $slug => $registrar ) {
			$registrar( $slug );
		}
		foreach ( self::$write_registrars as $slug => $registrar ) {
			$registrar( $slug );
		}
	}

	public static function reset_for_tests(): void {
		self::$read_registrars  = array();
		self::$write_registrars = array();
	}
}
