<?php
/**
 * Standalone CLI tests with in-memory WordPress and MCP Adapter stubs.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

use OpenSEO\WordPressCompanion\Ability_Registry;
use OpenSEO\WordPressCompanion\Mcp_Server;
use OpenSEO\WordPressCompanion\Permissions;
use WP\MCP\Core\McpAdapter;
use WP\MCP\Transport\HttpTransport;

if ( 'cli' === PHP_SAPI && ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', __DIR__ . '/' );
} else {
	exit;
}
defined( 'ABSPATH' ) || exit;

error_reporting( E_ALL );
set_error_handler(
	static function ( int $severity, string $message, string $file, int $line ): bool {
		throw new ErrorException( $message, 0, $severity, $file, $line );
	}
);

final class WP_Error {
	public function __construct( public string $code, public string $message, public array $data ) {}
}

final class WP_REST_Request {}

final class WP_Post {
	public function __construct(
		public int $ID,
		public string $post_type = 'post',
		public string $post_status = 'publish',
		public string $post_password = '',
		public int $post_parent = 0
	) {}
}

final class WP_Role {
	public function __construct( public array $capabilities ) {}

	public function add_cap( string $capability, bool $grant = true ): void {
		$this->capabilities[ $capability ] = $grant;
	}

	public function remove_cap( string $capability ): void {
		unset( $this->capabilities[ $capability ] );
	}
}

final class Mcp_Adapter_Stub {
	public array $calls = array();

	public function create_server(
		string $server_id,
		string $server_route_namespace,
		string $server_route,
		string $server_name,
		string $server_description,
		string $server_version,
		array $mcp_transports,
		?string $error_handler,
		?string $observability_handler = null,
		array $tools = array(),
		array $resources = array(),
		array $prompts = array(),
		?callable $transport_permission_callback = null
	): self {
		$this->calls[] = func_get_args();
		return $this;
	}
}

$actions = $role_objects = $posts = $categories = $abilities = $user_caps = array();
$blog_id = 1;
$blog_stack = array();
$site_ids = array( 1, 2 );
$wp_version = '6.8.9';
$user_id = 0;
$multisite = $super_admin = false;
$user_blogs = array( 1 );
$activation = $deactivation = null;

function __( string $text, string $domain ): string {
	return $text;
}

function esc_html__( string $text, string $domain ): string {
	return htmlspecialchars( $text, ENT_QUOTES, 'UTF-8' );
}

function add_action( string $hook, callable $callback ): void {
	$GLOBALS['actions'][ $hook ][] = $callback;
}

function do_action( string $hook, ...$args ): void {
	foreach ( $GLOBALS['actions'][ $hook ] ?? array() as $callback ) {
		$callback( ...$args );
	}
}

function register_activation_hook( string $file, callable $callback ): void {
	$GLOBALS['activation'] = $callback;
}

function register_deactivation_hook( string $file, callable $callback ): void {
	$GLOBALS['deactivation'] = $callback;
}

function wp_roles(): object {
	return (object) array( 'role_objects' => $GLOBALS['role_objects'][ get_current_blog_id() ] ?? array() );
}

function get_role( string $name ): ?WP_Role {
	return wp_roles()->role_objects[ $name ] ?? null;
}

function add_role( string $name, string $label, array $capabilities ): void {
	$GLOBALS['role_objects'][ get_current_blog_id() ][ $name ] = new WP_Role( $capabilities );
}

function remove_role( string $name ): void {
	unset( $GLOBALS['role_objects'][ get_current_blog_id() ][ $name ] );
}

function get_current_user_id(): int {
	return $GLOBALS['user_id'];
}

function is_user_logged_in(): bool {
	return 0 !== get_current_user_id();
}

function wp_get_current_user(): object {
	return (object) array( 'allcaps' => $GLOBALS['user_caps'] );
}

function current_user_can( string $capability, ...$args ): bool {
	return ( is_multisite() && is_super_admin( get_current_user_id() ) )
		|| ! empty( wp_get_current_user()->allcaps[ $capability ] );
}

function is_multisite(): bool {
	return $GLOBALS['multisite'];
}

function is_super_admin( int $user ): bool {
	return $user === get_current_user_id() && $GLOBALS['super_admin'];
}

function get_current_blog_id(): int {
	return $GLOBALS['blog_id'];
}

function is_user_member_of_blog( int $user, int $blog ): bool {
	return $user === get_current_user_id() && in_array( $blog, $GLOBALS['user_blogs'], true );
}

function get_current_network_id(): int {
	return 1;
}

function get_sites( array $query ): array {
	return array_slice( $GLOBALS['site_ids'], $query['offset'], $query['number'] );
}

function switch_to_blog( int $site_id ): void {
	$GLOBALS['blog_stack'][] = get_current_blog_id();
	$GLOBALS['blog_id']      = $site_id;
}

function restore_current_blog(): void {
	$GLOBALS['blog_id'] = array_pop( $GLOBALS['blog_stack'] );
}

function get_post_type_object( string $post_type ): ?object {
	$types = array(
		'post'              => true,
		'page'              => true,
		'seo_guide'         => true,
		'internal_note'     => false,
		'attachment'        => true,
		'revision'          => true,
		'elementor_library' => true,
	);
	return isset( $types[ $post_type ] ) ? (object) array( 'public' => $types[ $post_type ] ) : null;
}

function get_post( int $id ): ?WP_Post {
	return $GLOBALS['posts'][ $id ] ?? null;
}

function expect_same( mixed $expected, mixed $actual ): void {
	if ( $expected !== $actual ) {
		throw new RuntimeException( 'Expected ' . var_export( $expected, true ) . ', got ' . var_export( $actual, true ) );
	}
}

function expect_denied( int $status, bool|WP_Error $result ): void {
	expect_same( true, $result instanceof WP_Error );
	expect_same( 'openseo_forbidden', $result->code );
	expect_same( $status, $result->data['status'] );
}

function test( string $name, callable $assertions ): void {
	try {
		$assertions();
		++$GLOBALS['passed'];
		echo "PASS $name\n";
	} catch ( Throwable $error ) {
		++$GLOBALS['failed'];
		fwrite( STDERR, "FAIL $name: " . $error->getMessage() . "\n" );
	}
}

$passed = $failed = 0;

require dirname( __DIR__ ) . '/openseo-wordpress-companion.php';

test(
	'Unsupported WordPress adds admin notices and skips runtime hooks',
	static function (): void {
		do_action( 'plugins_loaded' );
		expect_same( true, isset( $GLOBALS['actions']['admin_notices'], $GLOBALS['actions']['network_admin_notices'] ) );
		expect_same( false, isset( $GLOBALS['actions']['mcp_adapter_init'] ) );
	}
);

$wp_version = '6.9.4';
unset( $actions['admin_notices'], $actions['network_admin_notices'] );

test(
	'Unavailable dependencies add an admin notice without registering the server hook',
	static function (): void {
		do_action( 'plugins_loaded' );
		expect_same( true, isset( $GLOBALS['actions']['admin_notices'] ) );
		expect_same( false, isset( $GLOBALS['actions']['mcp_adapter_init'] ) );
	}
);

class_alias( Mcp_Adapter_Stub::class, McpAdapter::class );

test(
	'An adapter without the Abilities API cannot initialize',
	static function (): void {
		expect_same( false, Mcp_Server::init() );
	}
);

// Availability changes here so the earlier tests exercise the missing API.
if ( ! function_exists( 'wp_register_ability' ) ) {
	function wp_register_ability( string $name, array $args ): void {
		$GLOBALS['abilities'][ $name ] = $args;
	}

	function wp_register_ability_category( string $name, array $args ): void {
		$GLOBALS['categories'][ $name ] = $args;
	}
}

unset( $actions['admin_notices'], $actions['network_admin_notices'] );
do_action( 'plugins_loaded' );

$read = OPENSEO_WP_COMPANION_CAP_READ;
$private = OPENSEO_WP_COMPANION_CAP_READ_PRIVATE;
$reader = OPENSEO_WP_COMPANION_ROLE_READER;
$reader_caps = array( 'read' => true, $read => true );
add_role( 'subscriber', 'Subscriber', array( 'read' => true ) );
add_role( 'author', 'Author', array( 'read' => true, 'edit_posts' => true, 'publish_posts' => true ) );
add_role( 'administrator', 'Administrator', array( 'read' => true, 'manage_options' => true ) );

test(
	'Activation provisions only the dedicated read-only role',
	static function () use ( $reader, $reader_caps, $read, $private ): void {
		$GLOBALS['activation']( false );
		expect_same( $reader_caps, get_role( $reader )->capabilities );
		foreach ( array( 'subscriber', 'author', 'administrator' ) as $role ) {
			expect_same( false, array_key_exists( $read, get_role( $role )->capabilities ) );
			expect_same( false, array_key_exists( $private, get_role( $role )->capabilities ) );
		}
	}
);

test(
	'Activation restores the exact role capabilities on an existing installation',
	static function () use ( $reader, $reader_caps, $read, $private ): void {
		get_role( $reader )->capabilities = array_fill_keys(
			array( 'edit_posts', 'edit_pages', 'publish_posts', 'delete_posts', 'upload_files', 'manage_options', $private ),
			true
		);
		get_role( $reader )->add_cap( $read, false );
		Permissions::install_role_and_caps();
		Permissions::install_role_and_caps();
		$actual = get_role( $reader )->capabilities;
		ksort( $actual );
		ksort( $reader_caps );
		expect_same( $reader_caps, $actual );
	}
);

test(
	'Deactivation preserves the reader role',
	static function () use ( $reader ): void {
		$role = get_role( $reader );
		$GLOBALS['deactivation']( false );
		expect_same( $role, get_role( $reader ) );
	}
);

test(
	'Anonymous access returns 401',
	static function (): void {
		expect_denied( 401, Permissions::can_access_mcp_server( new WP_REST_Request() ) );
	}
);

$user_id = 7;
foreach ( array( 'subscriber', 'author', 'administrator', $reader ) as $role ) {
	$user_caps = get_role( $role )->capabilities;
	test(
		"Transport gate for $role",
		static function () use ( $role, $reader ): void {
			$result = Permissions::can_access_mcp_server();
			if ( $role === $reader ) {
				expect_same( true, $result );
			} else {
				expect_denied( 403, $result );
			}
		}
	);
}

$multisite = true;
$user_blogs = array( 2 );

test(
	'Multisite denies a non-member even with both OpenSEO capabilities',
	static function () use ( $private ): void {
		$GLOBALS['user_caps'][ $private ] = true;
		expect_denied( 403, Permissions::can_access_mcp_server() );
		expect_same( false, Permissions::can_read_private() );
	}
);

$user_blogs = array( 1 );
$super_admin = true;
$user_caps = get_role( 'administrator' )->capabilities;

test(
	'Multisite super admins require explicit grants for both scopes',
	static function () use ( $read, $private ): void {
		expect_denied( 403, Permissions::can_access_mcp_server() );
		$GLOBALS['user_caps'][ $read ] = true;
		expect_same( true, Permissions::can_access_mcp_server() );
		expect_same( false, Permissions::can_read_private() );
		$GLOBALS['user_caps'][ $private ] = true;
		expect_same( true, Permissions::can_read_private() );
	}
);

$multisite = $super_admin = false;
$user_caps = $reader_caps;

foreach ( array( 'post', 'page', 'seo_guide', 'attachment', 'revision', 'elementor_library', 'internal_note', 'unknown' ) as $type ) {
	test(
		"Post type eligibility for $type",
		static function () use ( $type ): void {
			expect_same( in_array( $type, array( 'post', 'page', 'seo_guide' ), true ), Permissions::is_eligible_post_type( $type ) );
		}
	);
}

$posts = array(
	1 => new WP_Post( 1 ),
	2 => new WP_Post( 2, 'post', 'private' ),
	3 => new WP_Post( 3, 'post', 'draft' ),
	4 => new WP_Post( 4, 'post', 'publish', 'secret' ),
	5 => new WP_Post( 5, 'elementor_library' ),
);

test(
	'Published password-free posts are readable',
	static function () use ( $posts ): void {
		expect_same( true, Permissions::can_read_post( $posts[1] ) );
	}
);

foreach ( array( 'private', 'draft', 'pending', 'future', 'trash', 'auto-draft' ) as $status ) {
	test(
		"Reader cannot access post status $status",
		static function () use ( $status ): void {
			expect_denied( 403, Permissions::can_read_post( new WP_Post( 10, 'post', $status ) ) );
		}
	);
}

test(
	'Reader cannot access password-protected posts or excluded types',
	static function () use ( $posts ): void {
		expect_denied( 403, Permissions::can_read_post( $posts[4] ) );
		expect_denied( 403, Permissions::can_read_post( $posts[5] ) );
	}
);

foreach ( array( 0, 1, 2, 3, 4, 5, 99 ) as $parent_id ) {
	test(
		"Attachment visibility with parent ID $parent_id",
		static function () use ( $parent_id ): void {
			$result = Permissions::can_read_media( new WP_Post( 10, 'attachment', 'inherit', '', $parent_id ) );
			if ( $parent_id <= 1 ) {
				expect_same( true, $result );
			} else {
				expect_denied( 403, $result );
			}
		}
	);
}

test(
	'Media gate also checks the attachment itself',
	static function () use ( $posts ): void {
		expect_denied( 403, Permissions::can_read_media( $posts[1] ) );
		expect_denied( 403, Permissions::can_read_media( new WP_Post( 10, 'attachment', 'private' ) ) );
		expect_denied( 403, Permissions::can_read_media( new WP_Post( 10, 'attachment', 'private', '', 1 ) ) );
	}
);

$user_caps[ $private ] = true;

test(
	'Explicit private scope grants eligible private, unpublished and protected content',
	static function () use ( $posts ): void {
		expect_same( true, Permissions::can_read_private() );
		expect_same( false, current_user_can( 'read_post', 2 ) );
		foreach ( array( 2, 3, 4 ) as $post_id ) {
			expect_same( true, Permissions::can_read_post( $posts[ $post_id ] ) );
		}
		expect_same( true, Permissions::can_read_media( new WP_Post( 10, 'attachment', 'inherit', '', 2 ) ) );
		expect_same( true, Permissions::can_read_media( new WP_Post( 10, 'attachment', 'private' ) ) );
		expect_denied( 403, Permissions::can_read_post( $posts[5] ) );
		expect_denied( 403, Permissions::can_read_post( new WP_Post( 10, 'post', 'trash' ) ) );
	}
);

$user_caps = array( 'read' => true, $private => true );

test(
	'Private capability alone cannot authorize transport, posts or media',
	static function () use ( $posts ): void {
		expect_same( false, Permissions::can_read_private() );
		expect_denied( 403, Permissions::can_access_mcp_server() );
		expect_denied( 403, Permissions::can_read_post( $posts[1] ) );
		expect_denied( 403, Permissions::can_read_media( new WP_Post( 10, 'attachment', 'inherit', '', 1 ) ) );
	}
);

$adapter = new McpAdapter();

test(
	'M1 registers the category and guards the empty MCP tool list',
	static function () use ( $adapter ): void {
		expect_same( false, isset( $GLOBALS['actions']['admin_notices'] ) );
		expect_same( array(), Ability_Registry::get_ability_names() );
		do_action( 'wp_abilities_api_categories_init' );
		do_action( 'wp_abilities_api_init' );
		do_action( 'mcp_adapter_init', $adapter );
		expect_same( array( 'openseo-read' ), array_keys( $GLOBALS['categories'] ) );
		expect_same( array(), $GLOBALS['abilities'] );
		expect_same( array(), $adapter->calls );
	}
);

$registrar = static function ( string $name ): void {
	wp_register_ability( $name, array( 'category' => 'openseo-read' ) );
};

foreach ( array( 'webmastery/list-posts', 'mcp-adapter/execute-ability', 'mcp-adapter/discover-abilities', 'elementor/enable-elementor-abilities', 'openseo/' ) as $slug ) {
	test(
		"Registry rejects $slug",
		static function () use ( $slug, $registrar ): void {
			try {
				Ability_Registry::register( $slug, $registrar );
			} catch ( InvalidArgumentException $error ) {
				expect_same( array(), Ability_Registry::get_ability_names() );
				return;
			}
			throw new RuntimeException( 'Invalid ability name was accepted.' );
		}
	);
}

test(
	'The populated registry wires only its explicit names to the dedicated HTTP server',
	static function () use ( $registrar, $adapter ): void {
		$names = array( 'openseo/test-read-one', 'openseo/test-read-two' );
		foreach ( $names as $name ) {
			Ability_Registry::register( $name, $registrar );
		}
		wp_register_ability( 'openseo/test-unlisted', array() );
		wp_register_ability( 'mcp-adapter/execute-ability', array() );
		do_action( 'wp_abilities_api_init' );
		do_action( 'mcp_adapter_init', $adapter );

		expect_same( $names, Ability_Registry::get_ability_names() );
		foreach ( $names as $name ) {
			expect_same( array( 'category' => 'openseo-read' ), $GLOBALS['abilities'][ $name ] );
		}
		expect_same(
			array(
				array(
					'openseo-read-v1',
					'openseo-mcp/v1',
					'mcp',
					'OpenSEO Read',
					'Read-only WordPress abilities for OpenSEO.',
					'1.0.0',
					array( HttpTransport::class ),
					null,
					null,
					$names,
					array(),
					array(),
					array( Permissions::class, 'can_access_mcp_server' ),
				),
			),
			$adapter->calls
		);
	}
);

test(
	'Role cleanup strips both OpenSEO caps while retaining unrelated caps',
	static function () use ( $reader, $read, $private ): void {
		get_role( 'subscriber' )->add_cap( $read );
		get_role( 'author' )->add_cap( $private, false );
		get_role( 'administrator' )->add_cap( $private );
		Permissions::remove_role_and_caps();
		expect_same( null, get_role( $reader ) );
		expect_same( array( 'read' => true ), get_role( 'subscriber' )->capabilities );
		expect_same( array( 'read' => true, 'edit_posts' => true, 'publish_posts' => true ), get_role( 'author' )->capabilities );
		expect_same( array( 'read' => true, 'manage_options' => true ), get_role( 'administrator' )->capabilities );
	}
);

test(
	'Network activation and uninstall operate on existing sites and restore the current site',
	static function () use ( $reader, $reader_caps, $posts ): void {
		$GLOBALS['multisite'] = true;
		$GLOBALS['activation']( true );
		expect_same( 1, get_current_blog_id() );
		foreach ( array( 1, 2 ) as $site_id ) {
			expect_same( $reader_caps, $GLOBALS['role_objects'][ $site_id ][ $reader ]->capabilities );
		}

		define( 'WP_UNINSTALL_PLUGIN', 'openseo-wordpress-companion/openseo-wordpress-companion.php' );
		require dirname( __DIR__ ) . '/uninstall.php';
		expect_same( 1, get_current_blog_id() );
		foreach ( array( 1, 2 ) as $site_id ) {
			expect_same( false, isset( $GLOBALS['role_objects'][ $site_id ][ $reader ] ) );
		}
		expect_same( $posts, $GLOBALS['posts'] );
	}
);

echo "$passed passed, $failed failed\n";
exit( $failed > 0 ? 1 : 0 );
