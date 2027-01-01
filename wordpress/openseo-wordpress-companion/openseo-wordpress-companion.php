<?php
/**
 * Plugin Name: OpenSEO WordPress Companion
 * Description: Read-only WordPress MCP companion for OpenSEO.
 * Version: 1.0.0
 * Requires at least: 6.9
 * Requires PHP: 8.0
 * License: GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/old-licenses/gpl-2.0.html
 * Text Domain: openseo-wordpress-companion
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

define( 'OPENSEO_WP_COMPANION_VERSION', '1.0.0' );
define( 'OPENSEO_WP_COMPANION_CONTRACT_VERSION', '1.0.0' );
define( 'OPENSEO_WP_COMPANION_MIN_WP', '6.9' );
define( 'OPENSEO_WP_COMPANION_MIN_PHP', '8.0' );
define( 'OPENSEO_WP_COMPANION_SERVER_ID', 'openseo-read-v1' );
define( 'OPENSEO_WP_COMPANION_NAMESPACE', 'openseo-mcp/v1' );
define( 'OPENSEO_WP_COMPANION_ROUTE', 'mcp' );

/**
 * Display the runtime requirements in the WordPress admin.
 */
function add_dependency_notice(): void {
	$notice = static function (): void {
		echo '<div class="notice notice-warning"><p>';
		echo esc_html__( 'OpenSEO WordPress Companion requires WordPress 6.9 or later with the Abilities API, PHP 8.0 or later, and the official MCP Adapter 0.7.4 or later.', 'openseo-wordpress-companion' );
		echo '</p></div>';
	};

	add_action( 'admin_notices', $notice );
	add_action( 'network_admin_notices', $notice );
}

// Keep files that use PHP 8 syntax behind the version check.
if ( version_compare( PHP_VERSION, OPENSEO_WP_COMPANION_MIN_PHP, '<' ) ) {
	add_dependency_notice();
	return;
}

require_once __DIR__ . '/includes/class-permissions.php';

define( 'OPENSEO_WP_COMPANION_CAP_READ', Permissions::CAP_READ );
define( 'OPENSEO_WP_COMPANION_CAP_READ_PRIVATE', Permissions::CAP_READ_PRIVATE );
define( 'OPENSEO_WP_COMPANION_ROLE_READER', Permissions::ROLE_READER );

register_activation_hook(
	__FILE__,
	static function ( bool $network_wide ): void {
		if ( is_multisite() && $network_wide ) {
			Permissions::for_each_network_site( array( Permissions::class, 'install_role_and_caps' ) );
			return;
		}

		Permissions::install_role_and_caps();
	}
);

register_deactivation_hook(
	__FILE__,
	static function (): void {
		// Preserve the reader role and its assignments for reactivation.
	}
);

add_action(
	'plugins_loaded',
	static function (): void {
		global $wp_version;

		if ( version_compare( $wp_version, OPENSEO_WP_COMPANION_MIN_WP, '<' ) ) {
			add_dependency_notice();
			return;
		}

		require_once __DIR__ . '/includes/class-ability-registry.php';
		require_once __DIR__ . '/includes/class-mcp-server.php';

		require_once __DIR__ . '/includes/class-stored-content.php';
		require_once __DIR__ . '/includes/class-builder-inspector.php';
		require_once __DIR__ . '/includes/class-link-inspector.php';
		require_once __DIR__ . '/includes/seo/class-yoast-adapter.php';
		require_once __DIR__ . '/includes/seo/class-rankmath-adapter.php';
		require_once __DIR__ . '/includes/seo/class-seo-adapter-manager.php';
		require_once __DIR__ . '/includes/class-read-abilities.php';

		Read_Abilities::register_all();

		if ( ! Mcp_Server::init() ) {
			add_dependency_notice();
		}
	}
);
