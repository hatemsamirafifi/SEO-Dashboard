<?php
/**
 * Dedicated OpenSEO read server integration.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

use WP\MCP\Core\McpAdapter;
use WP\MCP\Transport\HttpTransport;

defined( 'ABSPATH' ) || exit;

final class Mcp_Server {
	public static function init(): bool {
		if ( ! class_exists( McpAdapter::class ) || ! function_exists( 'wp_register_ability' )
			|| ! function_exists( 'wp_register_ability_category' )
			|| ( defined( 'WP_MCP_VERSION' ) && version_compare( WP_MCP_VERSION, '0.7.4', '<' ) )
		) {
			return false;
		}

		add_action( 'wp_abilities_api_categories_init', array( Ability_Registry::class, 'register_category' ) );
		add_action( 'wp_abilities_api_init', array( Ability_Registry::class, 'register_all' ) );
		add_action( 'mcp_adapter_init', array( self::class, 'register_server' ) );

		return true;
	}

	public static function register_server( McpAdapter $adapter ): void {
		$tools = Ability_Registry::get_ability_names();
		if ( empty( $tools ) ) {
			return;
		}

		$adapter->create_server(
			OPENSEO_WP_COMPANION_SERVER_ID,
			OPENSEO_WP_COMPANION_NAMESPACE,
			OPENSEO_WP_COMPANION_ROUTE,
			__( 'OpenSEO Read', 'openseo-wordpress-companion' ),
			__( 'Read-only WordPress abilities for OpenSEO.', 'openseo-wordpress-companion' ),
			OPENSEO_WP_COMPANION_CONTRACT_VERSION,
			array( HttpTransport::class ),
			null,
			null,
			$tools,
			array(),
			array(),
			array( Permissions::class, 'can_access_mcp_server' )
		);
	}
}
