<?php
/**
 * Standalone CLI tests with in-memory WordPress and MCP Adapter stubs.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

use OpenSEO\WordPressCompanion\Ability_Registry;
use OpenSEO\WordPressCompanion\Builder_Inspector;
use OpenSEO\WordPressCompanion\RankMath_Adapter;
use OpenSEO\WordPressCompanion\Seo_Adapter_Manager;
use OpenSEO\WordPressCompanion\Yoast_Adapter;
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
		public int $post_parent = 0,
		public string $post_title = '',
		public string $post_name = '',
		public string $post_content = '',
		public string $post_excerpt = '',
		public string $post_mime_type = '',
		public string $post_modified_gmt = '2026-12-03 12:00:00',
		public string $post_date_gmt = '2026-12-01 12:00:00',
		public int $post_author = 1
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

$read_names = array_map(
	static fn( string $name ): string => 'openseo/' . $name,
	array( 'get-site-identity', 'list-content', 'get-content', 'list-taxonomies', 'list-media', 'get-media', 'get-seo-metadata', 'inspect-internal-links', 'inspect-builder' )
);

test(
	'M2 queues and registers exactly nine read-only abilities',
	static function () use ( $read_names ): void {
		expect_same( false, isset( $GLOBALS['actions']['admin_notices'] ) );
		expect_same( $read_names, Ability_Registry::get_ability_names() );
		do_action( 'wp_abilities_api_categories_init' );
		do_action( 'wp_abilities_api_init' );
		expect_same( array( 'openseo-read', 'openseo-write' ), array_keys( $GLOBALS['categories'] ) );
		expect_same( $read_names, Ability_Registry::get_ability_names() );
		expect_same(
			array_merge( $read_names, Ability_Registry::get_write_ability_names() ),
			array_keys( $GLOBALS['abilities'] )
		);

		foreach ( $read_names as $read_slug ) {
			$ability = $GLOBALS['abilities'][ $read_slug ];
			expect_same( 'openseo-read', $ability['category'] );
			expect_same( array( 'readonly' => true, 'destructive' => false, 'idempotent' => true ), $ability['meta']['annotations'] );
			expect_same( array( 'public' => true, 'type' => 'tool' ), $ability['meta']['mcp'] );
			expect_same( false, $ability['meta']['show_in_rest'] );
			expect_same( 'object', $ability['input_schema']['type'] );
			expect_same( 'object', $ability['output_schema']['type'] );
			expect_same( true, isset( $ability['output_schema']['properties']['contract_version'] ) );
			expect_same( false, $ability['input_schema']['additionalProperties'] );
			expect_denied( 403, $ability['permission_callback']( array() ) );
			expect_denied( 403, $ability['execute_callback']( array() ) );
		}
		foreach ( Ability_Registry::get_write_ability_names() as $write_slug ) {
			$ability = $GLOBALS['abilities'][ $write_slug ];
			expect_same( 'openseo-write', $ability['category'] );
			expect_same( false, $ability['meta']['annotations']['destructive'] );
			expect_same( true, $ability['meta']['annotations']['idempotent'] );
			expect_same( array( 'public' => true, 'type' => 'tool' ), $ability['meta']['mcp'] );
			expect_same( false, $ability['meta']['show_in_rest'] );
			expect_same( 'object', $ability['input_schema']['type'] );
			expect_same( 'object', $ability['output_schema']['type'] );
			expect_same( false, $ability['input_schema']['additionalProperties'] );
			expect_denied( 403, $ability['permission_callback']( array() ) );
			expect_denied( 403, $ability['execute_callback']( array() ) );
		}
	}
);

$registrar = static function ( string $name ): void {
	wp_register_ability( $name, array( 'category' => 'openseo-read' ) );
};

foreach ( array( 'webmastery/list-posts', 'mcp-adapter/execute-ability', 'mcp-adapter/discover-abilities', 'elementor/enable-elementor-abilities', 'openseo/' ) as $slug ) {
	test(
		"Registry rejects $slug",
		static function () use ( $slug, $registrar, $read_names ): void {
			try {
				Ability_Registry::register( $slug, $registrar );
			} catch ( InvalidArgumentException $error ) {
				expect_same( $read_names, Ability_Registry::get_ability_names() );
				return;
			}
			throw new RuntimeException( 'Invalid ability name was accepted.' );
		}
	);
}

test(
	'The populated registry wires only its explicit names to the dedicated HTTP server',
	static function () use ( $read_names, $adapter ): void {
		wp_register_ability( 'openseo/test-unlisted', array() );
		wp_register_ability( 'mcp-adapter/execute-ability', array() );
		do_action( 'wp_abilities_api_init' );
		do_action( 'mcp_adapter_init', $adapter );

		expect_same( $read_names, Ability_Registry::get_ability_names() );
		expect_same(
			array(
				array(
					'openseo-read-v1',
					'openseo-mcp/v1',
					'mcp',
					'OpenSEO Read',
					'Read-only WordPress abilities for OpenSEO.',
					'1.1.0',
					array( HttpTransport::class ),
					null,
					null,
					$read_names,
					array(),
					array(),
					array( Permissions::class, 'can_access_mcp_server' ),
				),
				array(
					'openseo-write-v1',
					'openseo-mcp/v1',
					'write',
					'OpenSEO Draft Write',
					'Approval-controlled draft-only WordPress abilities for OpenSEO.',
					'1.1.0',
					array( HttpTransport::class ),
					null,
					null,
					Ability_Registry::get_write_server_ability_names(),
					array(),
					array(),
					array( Permissions::class, 'can_access_write_mcp_server' ),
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

// M2 exercises the registered callbacks with a new in-memory site fixture.

final class WP_Query {
	public array $posts;
	public int $found_posts;

	public function __construct( array $args ) {
		$GLOBALS['queries'][] = $args;
		$rows = array_filter(
			$GLOBALS['posts'],
			static function ( WP_Post $post ) use ( $args ): bool {
				if ( ! in_array( $post->post_type, (array) $args['post_type'], true )
					|| ! in_array( $post->post_status, (array) $args['post_status'], true )
					|| ( isset( $args['has_password'] ) && $args['has_password'] !== ( '' !== $post->post_password ) )
					|| ( isset( $args['post_parent'] ) && $args['post_parent'] !== $post->post_parent )
					|| ( isset( $args['name'] ) && $args['name'] !== $post->post_name )
					|| ( isset( $args['s'] ) && ! str_contains( $post->post_title, $args['s'] ) )
					|| ( isset( $args['post_mime_type'] ) && ! str_starts_with( $post->post_mime_type, rtrim( $args['post_mime_type'], '*' ) ) )
					|| ( isset( $args['meta_key'] ) && $args['meta_value'] !== ( $GLOBALS['post_meta'][ $post->ID ][ $args['meta_key'] ] ?? null ) )
					|| ( isset( $args['meta_query'] ) && '' !== trim( $GLOBALS['post_meta'][ $post->ID ]['_wp_attachment_image_alt'] ?? '' ) ) ) {
					return false;
				}
				return true;
			}
		);
		if ( is_array( $args['orderby'] ?? null ) ) {
			usort( $rows, static fn( WP_Post $a, WP_Post $b ): int => array( $b->post_modified_gmt, $b->ID ) <=> array( $a->post_modified_gmt, $a->ID ) );
		}
		$this->found_posts = empty( $args['no_found_rows'] ) ? count( $rows ) : 0;
		$this->posts = array_slice( $rows, ( ( $args['paged'] ?? 1 ) - 1 ) * $args['posts_per_page'], $args['posts_per_page'] );
		if ( 'ids' === ( $args['fields'] ?? '' ) ) {
			$this->posts = array_column( $this->posts, 'ID' );
		}
	}
}

final class WP_Block_Type_Registry {
	public static function get_instance(): self {
		return new self();
	}

	public function is_registered( string $name ): bool {
		return in_array( $name, array( 'core/heading', 'core/paragraph', 'core/group', 'custom/registered' ), true );
	}
}

function is_wp_error( mixed $value ): bool {
	return $value instanceof WP_Error;
}

function has_blocks( string $html ): bool {
	return str_contains( $html, '<!-- wp:' );
}

// Loaded conditionally to exercise both core and fallback block inspection.
function load_block_parser_fixture(): void {
	function parse_blocks( string $html ): array {
		++$GLOBALS['parse_calls'];
		return $GLOBALS['parse_result'];
	}
}

function get_post_types( array $query, string $output = 'names' ): array {
	$objects = array();
	foreach ( array( 'post', 'page', 'seo_guide', 'elementor_library', 'attachment', 'revision' ) as $name ) {
		$objects[ $name ] = (object) array( 'name' => $name, 'label' => ucfirst( $name ), 'public' => true );
	}

	return 'objects' === $output ? $objects : array_combine( array_keys( $objects ), array_keys( $objects ) );
}

function site_url(): string {
	return $GLOBALS['site_url'];
}

function home_url( string $path = '' ): string {
	return $GLOBALS['home_url'] . $path;
}

function is_subdomain_install(): bool {
	return $GLOBALS['subdomain'];
}

function get_locale(): string {
	return 'ar';
}

function wp_timezone_string(): string {
	return 'Africa/Cairo';
}

function get_option( string $key ): mixed {
	if ( 'openseo_wp_companion_db_version' === $key ) {
		return $GLOBALS['options'][ $key ] ?? '1.1.0';
	}
	expect_same( 'blogname', $key );
	return 'موقع الاختبار';
}

function update_option( string $key, mixed $value, bool $autoload = false ): bool {
	$GLOBALS['options'][ $key ] = $value;
	return true;
}

function delete_option( string $key ): bool {
	unset( $GLOBALS['options'][ $key ] );
	return true;
}

function wp_get_theme(): object {
	return new class() {
		public function get_stylesheet(): string {
			return 'test-theme';
		}

		public function get( string $field ): string {
			return 'Name' === $field ? 'Test Theme' : '1.0.0';
		}
	};
}

function get_post_meta( int $id, string $key, bool $single ): mixed {
	$GLOBALS['read_meta_keys'][] = $key;
	return $GLOBALS['post_meta'][ $id ][ $key ] ?? '';
}

function get_permalink( object $post ): string {
	return home_url( '/' ) . $post->post_name . '/';
}

function get_the_author_meta( string $field, int $id ): string {
	return 'مؤلف';
}

function get_post_thumbnail_id( object $post ): int {
	return (int) ( $GLOBALS['post_meta'][ $post->ID ]['_thumbnail_id'] ?? 0 );
}

function sanitize_title_for_query( string $slug ): string {
	return strtolower( trim( $slug ) );
}

function wp_strip_all_tags( string $html ): string {
	return trim( strip_tags( preg_replace( '~<(script|style)[^>]*>.*?</\1>~is', '', $html ) ?? $html ) );
}

function get_taxonomies( array $query, string $output ): array {
	return array_filter( $GLOBALS['taxonomies'], static fn( object $tax ): bool => $tax->public );
}

function get_object_taxonomies( string $post_type, string $output ): array {
	return $GLOBALS['taxonomies'];
}

function wp_get_object_terms( int $id, string $taxonomy ): array {
	return $GLOBALS['post_terms'][ $id ][ $taxonomy ] ?? array();
}

function get_terms( array $args ): array {
	$GLOBALS['term_query'] = $args;
	$terms = array();
	foreach ( (array) $args['taxonomy'] as $taxonomy ) {
		$terms = array_merge( $terms, wp_get_object_terms( 10, $taxonomy ) );
	}
	return array_slice( $terms, $args['offset'], $args['number'] );
}

function wp_get_attachment_metadata( int $id, bool $unfiltered ): array|false {
	return $GLOBALS['attachment_meta'][ $id ] ?? false;
}

function wp_get_attachment_url( int $id ): string {
	return home_url( '/media/' ) . $id . '.jpg';
}

function url_to_postid( string $url ): int {
	$GLOBALS['resolved_urls'][] = $url;
	return $GLOBALS['url_ids'][ $url ] ?? 0;
}

function is_singular(): bool {
	return 0 !== get_queried_object_id();
}

function get_queried_object_id(): int {
	return $GLOBALS['queried_post'];
}

function wp_get_document_title(): string {
	return 'عنوان المستند';
}

function did_action( string $hook ): int {
	return (int) ( 'elementor/loaded' === $hook && $GLOBALS['elementor_loaded'] );
}

function run_ability( string $name, ?array $input = null ): array|WP_Error {
	$ability = $GLOBALS['abilities'][ 'openseo/' . $name ];
	expect_same( true, $ability['permission_callback']( $input ) );
	$result = $ability['execute_callback']( $input );
	if ( is_array( $result ) ) {
		expect_same( '1.1.0', $result['contract_version'] );
		expect_schema( $ability['output_schema'], $result );
	}
	return $result;
}

function expect_schema( array $schema, mixed $value ): void {
	$type = match ( gettype( $value ) ) {
		'NULL' => 'null',
		'array' => array_key_exists( 0, $value ) || array() === $value ? 'array' : 'object',
		default => gettype( $value ),
	};
	expect_same( true, in_array( $type, (array) $schema['type'], true ) );
	if ( isset( $schema['enum'] ) ) {
		expect_same( true, in_array( $value, $schema['enum'], true ) );
	}
	if ( 'object' === $type ) {
		expect_same( array(), array_values( array_diff( $schema['required'], array_keys( $value ) ) ) );
		expect_same( array(), array_values( array_diff( array_keys( $value ), array_keys( $schema['properties'] ) ) ) );
		foreach ( $value as $name => $field ) {
			expect_schema( $schema['properties'][ $name ], $field );
		}
	} elseif ( 'array' === $type ) {
		foreach ( $value as $item ) {
			expect_schema( $schema['items'], $item );
		}
	}
}

function expect_error_code( string $name, array $input, string $code ): void {
	$result = run_ability( $name, $input );
	expect_same( true, $result instanceof WP_Error );
	expect_same( 'openseo_' . $code, $result->code );
}

$multisite = $subdomain = $elementor_loaded = false;
$user_caps = $reader_caps;
$site_url = 'https://example.test/wordpress';
$home_url = 'https://example.test/blog';
$queries = $read_meta_keys = $resolved_urls = array();
$queried_post = 0;
$parse_calls = 0;
$raw = '<!-- wp:heading --><h2>عنوان عربي</h2><!-- /wp:heading --><!-- wp:vendor/mystery {"note":"بيانات"} --><p>مرحبا world</p><!-- /wp:vendor/mystery -->';
$posts = array(
	10 => new WP_Post( 10, 'seo_guide', post_title: 'دليل السيو', post_name: 'guide', post_content: $raw, post_excerpt: 'ملخص' ),
	11 => new WP_Post( 11, post_title: 'Elementor', post_name: 'elementor', post_content: '<p>Layout</p>' ),
	12 => new WP_Post( 12, 'post', 'private', post_title: 'PRIVATE TARGET TITLE', post_name: 'private-target' ),
	13 => new WP_Post( 13, 'post', 'draft', post_title: 'DRAFT TITLE', post_name: 'draft' ),
	14 => new WP_Post( 14, 'post', 'publish', 'secret', post_name: 'protected' ),
	15 => new WP_Post( 15, 'post', post_title: 'Links', post_name: 'links' ),
	21 => new WP_Post( 21, 'attachment', 'inherit', post_parent: 10, post_title: 'صورة', post_mime_type: 'image/jpeg' ),
	22 => new WP_Post( 22, 'attachment', 'inherit', post_parent: 12, post_title: 'Hidden media', post_mime_type: 'image/png' ),
	23 => new WP_Post( 23, 'attachment', 'inherit', post_parent: 10, post_title: 'With alt', post_mime_type: 'image/png' ),
	24 => new WP_Post( 24, 'attachment', 'inherit', post_title: 'No parent', post_mime_type: 'audio/mpeg' ),
	31 => new WP_Post( 31, 'revision', 'inherit', post_parent: 10, post_content: 'PRIVATE REVISION BODY' ),
	32 => new WP_Post( 32, 'revision', 'inherit', post_parent: 10, post_modified_gmt: '2026-12-04 10:00:00' ),
);
$post_meta = array(
	10 => array( '_thumbnail_id' => 21 ),
	11 => array(
		'_elementor_edit_mode' => 'builder', '_elementor_version' => '3.28.1',
		'_elementor_data' => '[{"elType":"container","elements":[{"elType":"widget","settings":{"private":"DO NOT EXPOSE"}},{"elType":"widget"}]}]',
	),
	12 => array( '_thumbnail_id' => 21 ),
	23 => array( '_wp_attachment_image_alt' => 'نص بديل' ),
);
$attachment_meta = array( 21 => array( 'width' => 600, 'height' => 400, 'filesize' => 28000 ) );
$taxonomies = array();
foreach ( array( 'category', 'post_tag', 'topic', 'private_tax' ) as $type ) {
	$taxonomies[ $type ] = (object) array( 'name' => $type, 'label' => ucfirst( $type ), 'public' => 'private_tax' !== $type, 'hierarchical' => 'category' === $type );
}
$post_terms = array(
	10 => array(
		'category' => array( (object) array( 'term_id' => 8, 'taxonomy' => 'category', 'name' => 'بحث', 'slug' => 'search', 'parent' => 0 ) ),
		'topic' => array( (object) array( 'term_id' => 9, 'taxonomy' => 'topic', 'name' => 'تحسين', 'slug' => 'optimization', 'parent' => 0 ) ),
	),
);

test( 'Site identity includes subdirectory, multisite, scopes, eligible types, and versions', static function () use ( $read_names, $private ): void {
	$GLOBALS['multisite'] = true;
	$GLOBALS['user_blogs'] = array( 1 );
	define( 'WP_MCP_VERSION', '0.7.4' );
	try {
		$result = run_ability( 'get-site-identity' );
		expect_same( 'https://example.test/wordpress', $result['site_url'] );
		expect_same( 'https://example.test/blog', $result['home_url'] );
		expect_same( 'موقع الاختبار', $result['site_name'] );
		expect_same( true, $result['is_multisite'] );
		expect_same( true, $result['is_subdirectory_install'] );
		expect_same( 1, $result['blog_id'] );
		expect_same( '0.7.4', $result['mcp_adapter_version'] );
		expect_same( array( 'post', 'page', 'seo_guide' ), array_column( $result['eligible_post_types'], 'post_type' ) );
		expect_same(
			array(
				'read_public'        => true,
				'read_private'       => false,
				'create_draft'       => false,
				'edit_draft'         => false,
				'edit_draft_seo'     => false,
				'edit_others_drafts' => false,
			),
			$result['current_user_scopes']
		);
		expect_same( $read_names, $result['available_abilities'] );
		$GLOBALS['user_caps'][ $private ] = true;
		expect_same( true, run_ability( 'get-site-identity' )['current_user_scopes']['read_private'] );
	} finally {
		$GLOBALS['multisite'] = false;
		unset( $GLOBALS['user_caps'][ $private ] );
	}
} );

test( 'List content clamps pagination and preserves Arabic post and excerpt fields', static function (): void {
	$result = run_ability( 'list-content', array( 'page' => 0, 'per_page' => 55, 'post_type' => 'seo_guide', 'search' => 'السيو', 'category' => 8, 'tag' => 'search', 'include_excerpt' => true, 'modified_after' => '2026-12-01T12:00:00+02:00' ) );
	expect_same( 1, $result['page'] );
	expect_same( 50, $result['per_page'] );
	expect_same( 'دليل السيو', $result['items'][0]['title'] );
	expect_same( 'ملخص', $result['items'][0]['excerpt'] );
	expect_same( 1000, run_ability( 'list-content', array( 'page' => 1001 ) )['page'] );
	$query = $GLOBALS['queries'][ count( $GLOBALS['queries'] ) - 2 ];
	expect_same( 'post_modified_gmt', $query['date_query'][0]['column'] );
	expect_same( 10, $query['date_query'][0]['after']['hour'] );
	expect_same( array( 'category', 'post_tag' ), array_column( $query['tax_query'], 'taxonomy' ) );
} );

test( 'Content listing denies nonpublic statuses and invalid post types and dates', static function (): void {
	foreach ( array( 'private', 'draft', 'pending', 'future' ) as $status ) {
		expect_error_code( 'list-content', array( 'status' => array( $status ) ), 'forbidden' );
	}
	expect_error_code( 'list-content', array( 'status' => array( 'trash' ) ), 'invalid_input' );
	expect_error_code( 'list-content', array( 'post_type' => 'elementor_library' ), 'invalid_input' );
	expect_error_code( 'list-content', array( 'modified_after' => '2026-02-30T12:00:00Z' ), 'invalid_input' );
	expect_same( array( 15, 11, 10 ), array_column( run_ability( 'list-content' )['items'], 'id' ) );
} );

test( 'Get content preserves block markup, counts Arabic and English words, and summarizes revisions', static function () use ( $raw ): void {
	$result = run_ability( 'get-content', array( 'slug' => 'guide', 'post_type' => 'seo_guide' ) );
	expect_same( $raw, $result['content_raw'] );
	expect_same( array( array( 'level' => 2, 'text' => 'عنوان عربي' ) ), $result['headings'] );
	expect_same( 4, $result['word_count'] );
	expect_same( array( 'vendor/mystery' ), $result['builder']['gutenberg']['unknown_block_names'] );
	expect_same( false, $result['builder']['safe_for_generic_content_edit'] );
	expect_same( array( 'count' => 2, 'latest_modified_gmt' => '2026-12-04 10:00:00' ), $result['revisions_summary'] );
	expect_same( false, str_contains( json_encode( $result, JSON_THROW_ON_ERROR ), 'PRIVATE REVISION BODY' ) );
	expect_same( 'بحث', $result['taxonomies']['categories'][0]['name'] );
	expect_same( 'تحسين', $result['taxonomies']['public_terms'][0]['name'] );
	expect_same( 21, $result['featured_media']['id'] );
	expect_same( true, in_array( 'content_raw', $result['untrusted_fields'], true ) );
} );

test( 'Get content truncates at a UTF-8 boundary and protects unpublished and password-protected posts', static function (): void {
	$fixture = $GLOBALS['posts'][11];
	$previous = $fixture->post_content;
	$fixture->post_content = str_repeat( 'a', 65535 ) . 'رر';
	try {
		$result = run_ability( 'get-content', array( 'post_id' => 11 ) );
		expect_same( 65535, strlen( $result['content_raw'] ) );
		expect_same( true, $result['truncated'] );
		expect_same( true, $result['is_elementor_managed'] );
	} finally {
		$fixture->post_content = $previous;
	}
	foreach ( array( 'get-content', 'get-seo-metadata', 'inspect-internal-links', 'inspect-builder' ) as $ability ) {
		foreach ( array( 12, 13, 14 ) as $id ) {
			expect_error_code( $ability, array( 'post_id' => $id ), 'forbidden' );
		}
		expect_error_code( $ability, array( 'post_id' => 404 ), 'not_found' );
	}
	expect_error_code( 'get-content', array(), 'invalid_input' );
	expect_error_code( 'get-content', array( 'post_id' => 10, 'slug' => 'guide' ), 'invalid_input' );
} );

test( 'Lists public taxonomies and bounded term pages', static function (): void {
	$list = run_ability( 'list-taxonomies' );
	expect_same( array( 'category', 'post_tag', 'topic' ), array_column( $list['taxonomies'], 'taxonomy' ) );
	expect_same( array( 'بحث', 'تحسين' ), array_column( $list['terms'], 'name' ) );
	$result = run_ability( 'list-taxonomies', array( 'taxonomy' => 'category', 'search' => 'بحث', 'per_page' => 1000 ) );
	expect_same( 100, $result['per_page'] );
	expect_same( 'بحث', $result['terms'][0]['name'] );
	expect_same( 'بحث', $GLOBALS['term_query']['search'] );
	expect_error_code( 'list-taxonomies', array( 'taxonomy' => 'private_tax' ), 'invalid_input' );
} );

test( 'Media pagination filters missing alt and checks parent visibility', static function (): void {
	$result = run_ability( 'list-media', array( 'mime_type_prefix' => 'image/', 'missing_alt_only' => true, 'per_page' => 60 ) );
	expect_same( 50, $result['per_page'] );
	expect_same( array( 21 ), array_column( $result['items'], 'id' ) );
	expect_same( '', $result['items'][0]['alt_text'] );
	expect_same( 28000, $result['items'][0]['filesize'] );
	$result = run_ability( 'list-media', array( 'search' => 'With alt' ) );
	expect_same( 'نص بديل', $result['items'][0]['alt_text'] );
	expect_same( null, $result['items'][0]['filesize'] );
} );

test( 'Get media only returns readable featured references', static function () use ( $private ): void {
	$result = run_ability( 'get-media', array( 'media_id' => 21 ) );
	expect_same( array( 10 ), $result['used_as_featured_on'] );
	expect_same( 600, $result['width'] );
	expect_same( 400, $result['height'] );
	expect_error_code( 'get-media', array( 'media_id' => 22 ), 'forbidden' );
	expect_error_code( 'get-media', array( 'media_id' => 10 ), 'forbidden' );
	expect_error_code( 'get-media', array( 'media_id' => 404 ), 'not_found' );
	$GLOBALS['user_caps'][ $private ] = true;
	try {
		expect_same( array( 10, 12 ), run_ability( 'get-media', array( 'media_id' => 21 ) )['used_as_featured_on'] );
		expect_same( 22, run_ability( 'get-media', array( 'media_id' => 22 ) )['id'] );
	} finally {
		unset( $GLOBALS['user_caps'][ $private ] );
	}
} );

test( 'Core SEO fallback distinguishes inherited values and unsupported metadata', static function (): void {
	$result = run_ability( 'get-seo-metadata', array( 'post_id' => 10 ) );
	expect_same( 'wordpress_core', $result['active_seo_plugin'] );
	expect_same( array( 'value' => 'دليل السيو', 'source' => 'inherited', 'provenance' => 'wp_posts.post_title', 'read_only' => true ), $result['fields']['seo_title'] );
	expect_same( 'unsupported', $result['fields']['meta_description']['source'] );
	expect_same( 'not_requested', $result['effective_head_status'] );
	expect_same( 'unsupported', run_ability( 'get-seo-metadata', array( 'post_id' => 10, 'verify_rendered_head' => true ) )['effective_head_status'] );
	$GLOBALS['queried_post'] = 10;
	try {
		$head = run_ability( 'get-seo-metadata', array( 'post_id' => 10, 'verify_rendered_head' => true ) );
		expect_same( 'available', $head['effective_head_status'] );
		expect_same( 'عنوان المستند', $head['rendered_head_summary']['title'] );
		expect_same( 'effective', $head['fields']['seo_title']['source'] );
		expect_same( null, $head['rendered_head_summary']['canonical'] );
	} finally {
		$GLOBALS['queried_post'] = 0;
	}
} );

test( 'AIOSEO and SEOPress are detection-only, with no metadata reads', static function (): void {
	define( 'AIOSEO_VERSION', '4.7.0' );
	define( 'SEOPRESS_VERSION', '8.4.0' );
	$plugins = array_column( Seo_Adapter_Manager::detect_plugins(), null, 'plugin_slug' );
	expect_same( 'detection_only', $plugins['all-in-one-seo-pack']['support_status'] );
	expect_same( 'detection_only', $plugins['wp-seopress']['support_status'] );
	expect_same( 'inactive', $plugins['wordpress-seo']['support_status'] );
	expect_same( 'supported', $plugins['mcp-adapter']['support_status'] );
	$keys = $GLOBALS['read_meta_keys'];
	$result = run_ability( 'get-seo-metadata', array( 'post_id' => 10, 'verify_rendered_head' => true ) );
	expect_same( 'wordpress_core', $result['active_seo_plugin'] );
	expect_same( 'unsupported', $result['effective_head_status'] );
	expect_same( $keys, $GLOBALS['read_meta_keys'] );
} );

test( 'Rank Math reads explicit Arabic fields, canonical, schema type, and normalized robots', static function (): void {
	define( 'RANK_MATH_VERSION', '1.0.256' );
	$GLOBALS['post_meta'][10] += array(
		'rank_math_title' => 'عنوان رانك ماث',
		'rank_math_description' => 'وصف عربي دقيق',
		'rank_math_canonical_url' => 'https://example.test/blog/guide/',
		'rank_math_robots' => array( 'index', 'follow', 'INDEX', null, array(), 'surprise' ),
		'rank_math_rich_snippet' => 'article',
	);
	$result = run_ability( 'get-seo-metadata', array( 'post_id' => 10 ) );
	expect_same( 'seo-by-rank-math', $result['active_seo_plugin'] );
	expect_same( '1.0.256', $result['active_seo_version'] );
	expect_same( 'عنوان رانك ماث', $result['fields']['seo_title']['value'] );
	expect_same( 'وصف عربي دقيق', $result['fields']['meta_description']['value'] );
	expect_same( array( 'index', 'follow' ), $result['fields']['robots']['value'] );
	expect_same( array( 'type' => 'article' ), $result['fields']['structured_data_summary']['value'] );
	expect_same( 'rank_math_title', RankMath_Adapter::inspect_post( 10 )['seo_title']['provenance'] );
	$GLOBALS['post_meta'][11]['rank_math_robots'] = array( 'follow' );
	expect_same( array( 'follow' ), RankMath_Adapter::inspect_post( 11 )['robots']['value'] );
} );

test( 'Yoast preserves Arabic, reports stored provenance, and takes precedence when both verified plugins are active', static function (): void {
	define( 'WPSEO_VERSION', '24.5' );
	$GLOBALS['post_meta'][10] += array(
		'_yoast_wpseo_title' => 'العنوان الأصلي %%sitename%%',
		'_yoast_wpseo_metadesc' => 'هذا وصف عربي',
		'_yoast_wpseo_meta-robots-noindex' => '1',
		'_yoast_wpseo_meta-robots-nofollow' => '1',
		'_yoast_wpseo_schema_page_type' => 'WebPage',
		'_yoast_wpseo_schema_article_type' => 'default',
	);
	$result = run_ability( 'get-seo-metadata', array( 'post_id' => 10, 'verify_rendered_head' => true ) );
	expect_same( 'wordpress-seo', $result['active_seo_plugin'] );
	expect_same( 'العنوان الأصلي %%sitename%%', $result['fields']['seo_title']['value'] );
	expect_same( 'هذا وصف عربي', $result['fields']['meta_description']['value'] );
	expect_same( 'explicit', $result['fields']['meta_description']['source'] );
	expect_same( '_yoast_wpseo_metadesc', $result['fields']['meta_description']['provenance'] );
	expect_same( array( 'noindex', 'nofollow' ), $result['fields']['robots']['value'] );
	expect_same( array( 'page_type' => 'WebPage' ), $result['fields']['structured_data_summary']['value'] );
	expect_same( 'unsupported', $result['fields']['canonical_url']['source'] );
	expect_same( 'unsupported', $result['effective_head_status'] );
	expect_same( array(), Yoast_Adapter::inspect_post( 11 ) );
	expect_same( 'inherited', run_ability( 'get-seo-metadata', array( 'post_id' => 11 ) )['fields']['seo_title']['source'] );
} );

test( 'Elementor ownership survives deactivation and exposes only bounded layout summaries', static function (): void {
	$result = run_ability( 'inspect-builder', array( 'post_id' => 11 ) );
	expect_same( 'elementor', $result['builder'] );
	expect_same( true, $result['is_elementor_managed'] );
	expect_same( 'builder', $result['elementor']['edit_mode'] );
	expect_same( '3.28.1', $result['elementor']['version'] );
	expect_same( 2, $result['elementor']['widget_count'] );
	expect_same( array( 'container', 'widget' ), $result['elementor']['element_types'] );
	expect_same( false, $result['safe_for_generic_content_edit'] );
	expect_same( false, str_contains( json_encode( $result, JSON_THROW_ON_ERROR ), 'DO NOT EXPOSE' ) );
	$GLOBALS['elementor_loaded'] = true;
	expect_same( array( 'detected' => true, 'version' => null ), Builder_Inspector::detect_installed_builders()['elementor'] );
	define( 'ELEMENTOR_VERSION', '3.28.1' );
	$plugins = array_column( Seo_Adapter_Manager::detect_plugins(), null, 'plugin_slug' );
	expect_same( 'ownership_detection_only', $plugins['elementor']['support_status'] );
} );

test( 'Builder inspection handles Classic, unknown nonempty structures, malformed JSON, and nested core blocks', static function (): void {
	$classic = new WP_Post( 80, post_content: '<p>نص عربي</p>' );
	$result = Builder_Inspector::inspect_post( $classic );
	expect_same( 'classic', $result['builder'] );
	expect_same( true, $result['safe_for_generic_content_edit'] );

	$unknown = new WP_Post( 81, post_content: '[layout_builder]markup[/layout_builder]' );
	expect_same( 'unknown', Builder_Inspector::inspect_post( $unknown )['builder'] );
	expect_same( false, Builder_Inspector::inspect_post( $unknown )['safe_for_generic_content_edit'] );
	$GLOBALS['post_meta'][81]['_elementor_data'] = '{"broken":';
	$malformed = Builder_Inspector::inspect_post( $unknown );
	expect_same( 'elementor', $malformed['builder'] );
	expect_same( null, $malformed['elementor']['widget_count'] );

	$core = new WP_Post( 82, post_content: '<!-- wp:group --><!-- wp:paragraph --><p>نص</p><!-- /wp:paragraph --><!-- /wp:group -->' );
	$result = Builder_Inspector::inspect_post( $core );
	expect_same( true, $result['safe_for_generic_content_edit'] );
	expect_same( array( 'core/group', 'core/paragraph' ), $result['gutenberg']['block_names'] );
	expect_same( 2, $result['gutenberg']['block_count'] );
	$core->post_content = '<!-- wp:core/not-real /-->';
	expect_same( array( 'core/not-real' ), Builder_Inspector::inspect_post( $core )['gutenberg']['unknown_block_names'] );
} );

test( 'Builder uses the core block parser and preserves registered custom blocks', static function (): void {
	load_block_parser_fixture();
	$fixture = new WP_Post( 83, post_content: '<!-- wp:group --><!-- wp:custom/registered /--><!-- /wp:group -->' );
	$GLOBALS['parse_result'] = array(
		array( 'blockName' => 'core/group', 'innerBlocks' => array( array( 'blockName' => 'custom/registered', 'innerBlocks' => array() ) ) ),
	);
	$result = Builder_Inspector::inspect_post( $fixture );
	expect_same( 1, $GLOBALS['parse_calls'] );
	expect_same( array( 'core/group', 'custom/registered' ), $result['gutenberg']['block_names'] );
	expect_same( array(), $result['gutenberg']['unknown_block_names'] );
	expect_same( false, $result['safe_for_generic_content_edit'] );
} );

test( 'Elementor inspection bounds deeply nested and oversized data while retaining ownership', static function (): void {
	$fixture = new WP_Post( 84, post_content: 'Classic-looking placeholder' );
	$GLOBALS['post_meta'][84]['_elementor_data'] = str_repeat( '[{"elType":"container","elements":', 40 ) . '[]' . str_repeat( '}]', 40 );
	$deep = Builder_Inspector::inspect_post( $fixture );
	expect_same( true, $deep['is_elementor_managed'] );
	expect_same( null, $deep['elementor']['widget_count'] );
	$GLOBALS['post_meta'][84]['_elementor_data'] = '["' . str_repeat( 'a', 1048576 ) . '"]';
	expect_same( array(), Builder_Inspector::inspect_post( $fixture )['elementor']['element_types'] );
} );

$posts[15]->post_content = <<<'HTML'
<!-- <a href="/blog/hidden/">comment</a> -->
<script>var ignored = '<a href="/blog/hidden/">script</a>';</script>
[unsafe_shortcode]
<p><a href="../guide/#section" rel="nofollow">مرحبًا <strong>بالعالم</strong></a></p>
<a href="https://external.test/out">external</a>
<a href="javascript:alert(1)">JS</a>
<a href="/blog/private-target/">private</a>
<a href="https://user:pass@example.test/blog/guide/">credentials</a>
<a href="java&#x09;script:alert(1)">control</a>
<a href="#intro">fragment</a>
<a href="mailto:test@example.test">email</a>
<a href="tel:+201234">phone</a>
<a href="http://">invalid</a>
<a href="/different-site/page/">other site</a>
<a href="">empty</a>
<a href="/blog/not-found/">unresolved</a>
HTML;
$url_ids = array(
	'https://example.test/blog/guide/' => 10,
	'https://example.test/blog/private-target/' => 12,
);

test( 'Links preserve Arabic anchors, classify schemes, and redact unreadable targets', static function (): void {
	$result = run_ability( 'inspect-internal-links', array( 'post_id' => 15 ) );
	expect_same( 13, $result['total_found'] );
	expect_same( false, $result['truncated'] );
	expect_same( array( 'internal', 'external', 'suspicious', 'internal', 'suspicious', 'suspicious', 'anchor', 'mailto', 'tel', 'invalid', 'external', 'invalid', 'internal' ), array_column( $result['links'], 'kind' ) );
	expect_same( 3, $result['internal_count'] );
	expect_same( 2, $result['external_count'] );
	expect_same( 3, $result['suspicious_count'] );
	expect_same( 'مرحبًا بالعالم', $result['links'][0]['anchor_text'] );
	expect_same( 'nofollow', $result['links'][0]['rel'] );
	expect_same( 'https://example.test/blog/guide/#section', $result['links'][0]['normalized_url'] );
	expect_same( 'resolved_readable', $result['links'][0]['target_status'] );
	expect_same( 10, $result['links'][0]['target_post_id'] );
	expect_same( 'outside_read_scope', $result['links'][3]['target_status'] );
	expect_same( null, $result['links'][3]['target_post_id'] );
	expect_same( 'unresolved_or_not_found', $result['links'][12]['target_status'] );
	expect_same( false, str_contains( json_encode( $result, JSON_THROW_ON_ERROR ), 'PRIVATE TARGET TITLE' ) );
	expect_same( array_merge( array_keys( $GLOBALS['url_ids'] ), array( 'https://example.test/blog/not-found/' ) ), $GLOBALS['resolved_urls'] );
} );

test( 'Link classification handles a query-only URL, dot segments, and unsafe schemes and authority', static function (): void {
	$fixture = $GLOBALS['posts'][15];
	$previous = $fixture->post_content;
	$fixture->post_content = '<a href="?topic=seo">query</a><a href="../guide/.">dots</a>'
		. '<a href="data:text/html,content">data</a><a href="VBScript:doSomething">vb</a>'
		. '<a href="https://user@example.test:bad/path">credentials</a><a href="https://example.test/blog/a%2f..">encoded path</a>';
	try {
		$result = run_ability( 'inspect-internal-links', array( 'post_id' => 15 ) );
		expect_same( array( 'internal', 'internal', 'suspicious', 'suspicious', 'suspicious', 'internal' ), array_column( $result['links'], 'kind' ) );
		expect_same( 'https://example.test/blog/links/?topic=seo', $result['links'][0]['normalized_url'] );
		expect_same( 'https://example.test/blog/guide/', $result['links'][1]['normalized_url'] );
	} finally {
		$fixture->post_content = $previous;
	}
} );

test( 'Link inspection caps returned links and bounds HTML scanning', static function (): void {
	$result = run_ability( 'inspect-internal-links', array( 'post_id' => 15, 'limit' => 0 ) );
	expect_same( 1, count( $result['links'] ) );
	expect_same( 13, $result['total_found'] );
	expect_same( true, $result['truncated'] );

	$fixture = $GLOBALS['posts'][15];
	$previous = $fixture->post_content;
	$fixture->post_content = str_repeat( '<a href="#top">أعلى</a>', 210 ) . str_repeat( ' ', 524288 ) . '<a href="#after">Outside prefix</a>';
	try {
		$result = run_ability( 'inspect-internal-links', array( 'post_id' => 15, 'limit' => 500 ) );
		expect_same( 200, count( $result['links'] ) );
		expect_same( 210, $result['total_found'] );
		expect_same( true, $result['truncated'] );
	} finally {
		$fixture->post_content = $previous;
	}
} );

test( 'Runtime metadata reads use fixed allowlists and M2 contains no write, shortcode, or external request calls', static function (): void {
	$keys = array(
		'_elementor_edit_mode', '_elementor_version', '_elementor_data', '_wp_attachment_image_alt',
		'_yoast_wpseo_title', '_yoast_wpseo_metadesc', '_yoast_wpseo_focuskw', '_yoast_wpseo_canonical',
		'_yoast_wpseo_meta-robots-noindex', '_yoast_wpseo_meta-robots-nofollow', '_yoast_wpseo_opengraph-title',
		'_yoast_wpseo_opengraph-description', '_yoast_wpseo_opengraph-image', '_yoast_wpseo_twitter-title',
		'_yoast_wpseo_twitter-description', '_yoast_wpseo_schema_page_type', '_yoast_wpseo_schema_article_type',
		'rank_math_title', 'rank_math_description', 'rank_math_focus_keyword', 'rank_math_canonical_url', 'rank_math_robots',
		'rank_math_facebook_title', 'rank_math_facebook_description', 'rank_math_facebook_image', 'rank_math_twitter_title',
		'rank_math_twitter_description', 'rank_math_rich_snippet',
	);
	expect_same( array(), array_values( array_diff( $GLOBALS['read_meta_keys'], $keys ) ) );
	$includes = dirname( __DIR__ ) . '/includes';
	$read_only_files = array(
		$includes . '/class-ability-registry.php',
		$includes . '/class-builder-inspector.php',
		$includes . '/class-link-inspector.php',
		$includes . '/class-mcp-server.php',
		$includes . '/class-permissions.php',
		$includes . '/class-read-abilities.php',
		$includes . '/class-stored-content.php',
	);
	foreach ( $read_only_files as $file ) {
		$source = file_get_contents( $file );
		expect_same( 0, preg_match( '/\b(?:do_shortcode|render_block|update_post_meta|add_post_meta|delete_post_meta|wp_insert_post|wp_update_post|wp_delete_post|wp_remote_get|wp_remote_request|filesize)\s*\(/', $source ) );
	}
	$all_files = array_merge( glob( $includes . '/class-*.php' ), glob( $includes . '/seo/class-*.php' ) );
	foreach ( $all_files as $file ) {
		$source = file_get_contents( $file );
		expect_same( 0, preg_match( '/\b(?:do_shortcode|render_block|wp_delete_post|wp_trash_post|wp_publish_post|wp_remote_get|wp_remote_post|wp_remote_request|curl_init|eval|filesize)\s*\(/', $source ) );
	}
} );

echo "$passed passed, $failed failed\n";
exit( $failed > 0 ? 1 : 0 );
