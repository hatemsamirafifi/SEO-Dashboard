<?php
/**
 * Explicit allowlist for OpenSEO read abilities.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Ability_Registry {
	/** @var array<string, callable(string): void> */
	private static array $registrars = array();

	/**
	 * Queue a read ability before the WordPress ability registry initializes.
	 *
	 * The registrar receives the exact ability name to register.
	 */
	public static function register( string $slug, callable $registrar ): void {
		if ( ! str_starts_with( $slug, 'openseo/' ) || ! preg_match( '~\Aopenseo/[a-z0-9-]+\z~', $slug ) ) {
			throw new \InvalidArgumentException( 'OpenSEO read abilities must use a valid openseo/ ability name.' );
		}

		self::$registrars[ $slug ] = $registrar;
	}

	/** @return list<string> */
	public static function get_ability_names(): array {
		return array_keys( self::$registrars );
	}

	public static function register_category(): void {
		wp_register_ability_category(
			'openseo-read',
			array(
				'label'       => __( 'OpenSEO Read', 'openseo-wordpress-companion' ),
				'description' => __( 'Read-only WordPress abilities for OpenSEO.', 'openseo-wordpress-companion' ),
			)
		);
	}

	public static function register_all(): void {
		foreach ( self::$registrars as $slug => $registrar ) {
			$registrar( $slug );
		}
	}
}
