<?php
/**
 * Remove the OpenSEO reader role and related role capabilities.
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

if ( is_multisite() ) {
	Permissions::for_each_network_site( array( Permissions::class, 'remove_role_and_caps' ) );
} else {
	Permissions::remove_role_and_caps();
}
