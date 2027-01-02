<?php
/**
 * Remove OpenSEO roles, capabilities, options, and mutation receipt table.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;
defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

if ( PHP_VERSION_ID < 80000 ) {
	return;
}

require_once __DIR__ . '/includes/class-permissions.php';
require_once __DIR__ . '/includes/class-receipt-store.php';

$cleanup = static function (): void {
	Permissions::remove_role_and_caps();
	Receipt_Store::drop_table();
	delete_option( 'openseo_wp_companion_db_version' );
};

if ( is_multisite() ) {
	Permissions::for_each_network_site( $cleanup );
} else {
	$cleanup();
}
