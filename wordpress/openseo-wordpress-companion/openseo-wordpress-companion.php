<?php
/**
 * Plugin Name: OpenSEO WordPress Companion
 * Description: Scoped read-only and approval-controlled draft-write WordPress MCP companion for OpenSEO.
 * Version: 1.1.0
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

define( 'OPENSEO_WP_COMPANION_VERSION', '1.1.0' );
define( 'OPENSEO_WP_COMPANION_CONTRACT_VERSION', '1.1.0' );
define( 'OPENSEO_WP_COMPANION_DB_VERSION', '1.1.0' );
define( 'OPENSEO_WP_COMPANION_MIN_WP', '6.9' );
define( 'OPENSEO_WP_COMPANION_MIN_PHP', '8.0' );
define( 'OPENSEO_WP_COMPANION_SERVER_ID', 'openseo-read-v1' );
define( 'OPENSEO_WP_COMPANION_NAMESPACE', 'openseo-mcp/v1' );
define( 'OPENSEO_WP_COMPANION_ROUTE', 'mcp' );
define( 'OPENSEO_WP_COMPANION_WRITE_SERVER_ID', 'openseo-write-v1' );
define( 'OPENSEO_WP_COMPANION_WRITE_ROUTE', 'write' );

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
require_once __DIR__ . '/includes/class-receipt-store.php';

define( 'OPENSEO_WP_COMPANION_CAP_READ', Permissions::CAP_READ );
define( 'OPENSEO_WP_COMPANION_CAP_READ_PRIVATE', Permissions::CAP_READ_PRIVATE );
define( 'OPENSEO_WP_COMPANION_CAP_CREATE_DRAFT', Permissions::CAP_CREATE_DRAFT );
define( 'OPENSEO_WP_COMPANION_CAP_EDIT_DRAFT', Permissions::CAP_EDIT_DRAFT );
define( 'OPENSEO_WP_COMPANION_CAP_EDIT_DRAFT_SEO', Permissions::CAP_EDIT_DRAFT_SEO );
define( 'OPENSEO_WP_COMPANION_CAP_EDIT_OTHERS_DRAFTS', Permissions::CAP_EDIT_OTHERS_DRAFTS );
define( 'OPENSEO_WP_COMPANION_ROLE_READER', Permissions::ROLE_READER );
define( 'OPENSEO_WP_COMPANION_ROLE_DRAFT_WRITER', Permissions::ROLE_DRAFT_WRITER );

register_activation_hook(
	__FILE__,
	static function ( bool $network_wide ): void {
		$provision = static function (): void {
			Permissions::install_role_and_caps();
			Receipt_Store::install_table();
			update_option( 'openseo_wp_companion_db_version', OPENSEO_WP_COMPANION_DB_VERSION, false );
		};

		if ( is_multisite() && $network_wide ) {
			Permissions::for_each_network_site( $provision );
			return;
		}

		$provision();
	}
);

register_deactivation_hook(
	__FILE__,
	static function (): void {
		// Preserve roles, assignments, and mutation receipts for reactivation and audit.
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

		// Upgrade existing 1.0.0 installs safely without granting write capabilities to reader accounts.
		if ( get_option( 'openseo_wp_companion_db_version' ) !== OPENSEO_WP_COMPANION_DB_VERSION ) {
			Permissions::install_role_and_caps();
			Receipt_Store::install_table();
			update_option( 'openseo_wp_companion_db_version', OPENSEO_WP_COMPANION_DB_VERSION, false );
		}

		require_once __DIR__ . '/includes/class-ability-registry.php';
		require_once __DIR__ . '/includes/class-mcp-server.php';

		require_once __DIR__ . '/includes/class-stored-content.php';
		require_once __DIR__ . '/includes/class-builder-inspector.php';
		require_once __DIR__ . '/includes/class-link-inspector.php';
		require_once __DIR__ . '/includes/seo/class-yoast-adapter.php';
		require_once __DIR__ . '/includes/seo/class-rankmath-adapter.php';
		require_once __DIR__ . '/includes/seo/class-seo-adapter-manager.php';
		require_once __DIR__ . '/includes/class-concurrency.php';
		require_once __DIR__ . '/includes/class-read-abilities.php';

		Read_Abilities::register_all();

		if ( file_exists( __DIR__ . '/includes/class-write-abilities.php' ) ) {
			require_once __DIR__ . '/includes/class-write-abilities.php';
			Write_Abilities::register_all();
		}

		if ( ! Mcp_Server::init() ) {
			add_dependency_notice();
		}
	}
);
