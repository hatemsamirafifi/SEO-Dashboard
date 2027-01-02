<?php
/**
 * Dedicated OpenSEO read and draft-write MCP server integration.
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
		$read_tools = Ability_Registry::get_ability_names();
		if ( ! empty( $read_tools ) ) {
			// Keep openseo-read-v1 strictly read-only for backward compatibility with 1.0.0.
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
				$read_tools,
				array(),
				array(),
				array( Permissions::class, 'can_access_mcp_server' )
			);
		}

		$write_tools = Ability_Registry::get_write_server_ability_names();
		if ( defined( 'OPENSEO_WP_COMPANION_WRITE_SERVER_ID' ) && ! empty( Ability_Registry::get_write_ability_names() ) ) {
			// Separate endpoint requiring explicit OpenSEO draft-write capabilities.
			$adapter->create_server(
				OPENSEO_WP_COMPANION_WRITE_SERVER_ID,
				OPENSEO_WP_COMPANION_NAMESPACE,
				OPENSEO_WP_COMPANION_WRITE_ROUTE,
				__( 'OpenSEO Draft Write', 'openseo-wordpress-companion' ),
				__( 'Approval-controlled draft-only WordPress abilities for OpenSEO.', 'openseo-wordpress-companion' ),
				OPENSEO_WP_COMPANION_CONTRACT_VERSION,
				array( HttpTransport::class ),
				null,
				null,
				$write_tools,
				array(),
				array(),
				array( Permissions::class, 'can_access_write_mcp_server' )
			);
		}
	}
}
