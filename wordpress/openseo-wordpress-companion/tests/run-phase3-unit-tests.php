<?php
/**
 * Standalone CLI unit tests for Phase 3 draft-write, SEO patch, concurrency,
 * Elementor guard, internal-link, and idempotency receipt abilities.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace {
	define( 'ABSPATH', __DIR__ . '/' );
	define( 'OPENSEO_WP_COMPANION_VERSION', '1.1.1' );
	define( 'OPENSEO_WP_COMPANION_CONTRACT_VERSION', '1.1.0' );
	define( 'WPSEO_VERSION', '28.0' );

	error_reporting( E_ALL );
	set_error_handler(
		static function ( int $severity, string $message, string $file, int $line ): bool {
			throw new \ErrorException( $message, 0, $severity, $file, $line );
		}
	);

	final class WP_Error {
		public function __construct( public string $code, public string $message, public array $data = array() ) {}
		public function get_error_code(): string { return $this->code; }
	}

	final class WP_REST_Request {}

	final class WP_Post {
		public function __construct(
			public int $ID,
			public string $post_type = 'post',
			public string $post_status = 'draft',
			public string $post_password = '',
			public int $post_parent = 0,
			public string $post_title = '',
			public string $post_name = '',
			public string $post_content = '',
			public string $post_excerpt = '',
			public string $post_mime_type = '',
			public string $post_modified_gmt = '2027-01-02 10:00:00',
			public string $post_date_gmt = '2027-01-02 09:00:00',
			public int $post_author = 7
		) {}
	}

	final class WP_Role {
		public function __construct( public array $capabilities ) {}
		public function add_cap( string $capability, bool $grant = true ): void { $this->capabilities[ $capability ] = $grant; }
		public function remove_cap( string $capability ): void { unset( $this->capabilities[ $capability ] ); }
	}

	$GLOBALS['roles']          = array();
	$GLOBALS['posts']          = array();
	$GLOBALS['post_meta']      = array();
	$GLOBALS['post_terms']     = array();
	$GLOBALS['terms']          = array(
		'category' => array( 5 => (object) array( 'term_id' => 5, 'taxonomy' => 'category', 'name' => 'أدلة SEO', 'slug' => 'seo-guides' ) ),
		'post_tag' => array( 9 => (object) array( 'term_id' => 9, 'taxonomy' => 'post_tag', 'name' => 'wordpress', 'slug' => 'wordpress' ) ),
	);
	$GLOBALS['abilities']      = array();
	$GLOBALS['user_id']        = 7;
	$GLOBALS['user_caps']      = array();
	$GLOBALS['multisite']      = false;
	$GLOBALS['super_admin']    = false;
	$GLOBALS['blog_id']        = 1;
	$GLOBALS['user_blogs']     = array( 1 );
	$GLOBALS['next_post_id']   = 100;
	$GLOBALS['rankmath_on']    = false;
	$GLOBALS['yoast_on']       = true;
	$GLOBALS['save_post_hits'] = 0;

	function __( string $text, string $domain = '' ): string { return $text; }
	function wp_roles(): object { return (object) array( 'role_objects' => $GLOBALS['roles'] ); }
	function get_role( string $name ): ?WP_Role { return $GLOBALS['roles'][ $name ] ?? null; }
	function add_role( string $name, string $label, array $caps ): void { $GLOBALS['roles'][ $name ] = new WP_Role( $caps ); }
	function remove_role( string $name ): void { unset( $GLOBALS['roles'][ $name ] ); }
	function get_current_user_id(): int { return $GLOBALS['user_id']; }
	function is_user_logged_in(): bool { return $GLOBALS['user_id'] > 0; }
	function wp_get_current_user(): object { return (object) array( 'allcaps' => $GLOBALS['user_caps'] ); }
	function current_user_can( string $cap ): bool {
		return ( $GLOBALS['multisite'] && $GLOBALS['super_admin'] ) || ! empty( $GLOBALS['user_caps'][ $cap ] );
	}
	function is_multisite(): bool { return $GLOBALS['multisite']; }
	function is_super_admin( int $id ): bool { return $GLOBALS['super_admin']; }
	function get_current_blog_id(): int { return $GLOBALS['blog_id']; }
	function is_user_member_of_blog( int $user, int $blog ): bool { return in_array( $blog, $GLOBALS['user_blogs'], true ); }
	function get_post_type_object( string $type ): ?object {
		return in_array( $type, array( 'post', 'page', 'attachment', 'revision', 'product' ), true )
			? (object) array( 'name' => $type, 'public' => 'revision' !== $type )
			: null;
	}
	function get_post( int $id ): ?WP_Post { return $GLOBALS['posts'][ $id ] ?? null; }
	function get_post_meta( int $id, string $key, bool $single = true ): mixed { return $GLOBALS['post_meta'][ $id ][ $key ] ?? ''; }
	function update_post_meta( int $id, string $key, mixed $value ): bool { $GLOBALS['post_meta'][ $id ][ $key ] = $value; return true; }
	function delete_post_meta( int $id, string $key ): bool { unset( $GLOBALS['post_meta'][ $id ][ $key ] ); return true; }
	function get_post_thumbnail_id( int $id ): int { return (int) ( $GLOBALS['post_meta'][ $id ]['_thumbnail_id'] ?? 0 ); }
	function set_post_thumbnail( int $id, int $media_id ): bool { $GLOBALS['post_meta'][ $id ]['_thumbnail_id'] = $media_id; return true; }
	function delete_post_thumbnail( int $id ): bool { unset( $GLOBALS['post_meta'][ $id ]['_thumbnail_id'] ); return true; }
	function clean_post_cache( int $id ): void {}
	function wp_cache_delete( int|string $key, string $group = '' ): bool { return true; }
	function apply_filters( string $hook, mixed $value ): mixed { return $value; }
	function do_action( string $hook, ...$args ): void { if ( 'save_post' === $hook ) { ++$GLOBALS['save_post_hits']; } }
	function home_url( string $path = '/' ): string { return 'https://example.test' . $path; }
	function get_permalink( object $post ): string { return 'https://example.test/' . ( $post->post_name ?: '?p=' . $post->ID ); }
	function wp_json_encode( mixed $value, int $flags = 0 ): string|false { return json_encode( $value, $flags ); }
	function wp_slash( mixed $value ): mixed { return $value; }
	function sanitize_text_field( string $value ): string { return trim( strip_tags( $value ) ); }
	function sanitize_textarea_field( string $value ): string { return trim( strip_tags( $value ) ); }
	function sanitize_title( string $value ): string { return strtolower( preg_replace( '~[^a-zA-Z0-9\x{0600}-\x{06FF}-]+~u', '-', trim( $value ) ) ?? '' ); }
	function esc_url( string $url ): string { return htmlspecialchars( $url, ENT_QUOTES, 'UTF-8' ); }
	function esc_html( string $text ): string { return htmlspecialchars( $text, ENT_QUOTES, 'UTF-8' ); }
	function term_exists( int $id, string $taxonomy ): bool { return isset( $GLOBALS['terms'][ $taxonomy ][ $id ] ); }
	function get_the_terms( int $post_id, string $taxonomy ): array { return $GLOBALS['post_terms'][ $post_id ][ $taxonomy ] ?? array(); }
	function wp_set_post_terms( int $post_id, array $ids, string $taxonomy, bool $append = false ): void {
		$items = array();
		foreach ( $ids as $id ) {
			if ( isset( $GLOBALS['terms'][ $taxonomy ][ $id ] ) ) {
				$items[] = $GLOBALS['terms'][ $taxonomy ][ $id ];
			}
		}
		$GLOBALS['post_terms'][ $post_id ][ $taxonomy ] = $items;
	}
	function wp_get_post_revisions( int $id, array $args = array() ): array { return array(); }
	function wp_insert_post( array $postarr, bool $wp_error = false ): int {
		$id = $GLOBALS['next_post_id']++;
		$post = new WP_Post(
			$id,
			$postarr['post_type'] ?? 'post',
			$postarr['post_status'] ?? 'draft',
			'',
			(int) ( $postarr['post_parent'] ?? 0 ),
			(string) ( $postarr['post_title'] ?? '' ),
			(string) ( $postarr['post_name'] ?? 'draft-' . $id ),
			(string) ( $postarr['post_content'] ?? '' ),
			(string) ( $postarr['post_excerpt'] ?? '' ),
			'',
			'2027-01-02 10:00:00',
			'2027-01-02 10:00:00',
			(int) ( $postarr['post_author'] ?? 7 )
		);
		$GLOBALS['posts'][ $id ] = $post;
		if ( ! empty( $postarr['post_category'] ) ) {
			wp_set_post_terms( $id, $postarr['post_category'], 'category', false );
		}
		return $id;
	}
	function wp_update_post( array $postarr, bool $wp_error = false ): int {
		$id = (int) $postarr['ID'];
		$post = $GLOBALS['posts'][ $id ];
		foreach ( array( 'post_status', 'post_title', 'post_content', 'post_excerpt', 'post_name' ) as $prop ) {
			if ( isset( $postarr[ $prop ] ) ) {
				$post->{$prop} = $postarr[ $prop ];
			}
		}
		if ( isset( $postarr['post_category'] ) ) {
			wp_set_post_terms( $id, $postarr['post_category'], 'category', false );
		}
		return $id;
	}
	function wp_register_ability( string $slug, array $config ): void { $GLOBALS['abilities'][ $slug ] = $config; }
	function wp_register_ability_category( string $name, array $config ): void {}
	function wp_strip_all_tags( string $html ): string { return trim( strip_tags( $html ) ); }
}

namespace OpenSEO\WordPressCompanion {
	// Load all Phase 3 Companion includes.
	require_once dirname( __DIR__ ) . '/includes/class-permissions.php';
	require_once dirname( __DIR__ ) . '/includes/class-receipt-store.php';
	require_once dirname( __DIR__ ) . '/includes/class-ability-registry.php';
	require_once dirname( __DIR__ ) . '/includes/class-stored-content.php';
	require_once dirname( __DIR__ ) . '/includes/class-builder-inspector.php';
	require_once dirname( __DIR__ ) . '/includes/class-link-inspector.php';
	require_once dirname( __DIR__ ) . '/includes/seo/class-yoast-adapter.php';
	require_once dirname( __DIR__ ) . '/includes/seo/class-rankmath-adapter.php';
	require_once dirname( __DIR__ ) . '/includes/seo/class-seo-adapter-manager.php';
	require_once dirname( __DIR__ ) . '/includes/class-concurrency.php';
	require_once dirname( __DIR__ ) . '/includes/class-write-abilities.php';

	Receipt_Store::use_memory_store( true );
	Write_Abilities::register_all();
	Ability_Registry::register_all();

	$passed = 0;
	$failed = 0;

	function expect_same( mixed $expected, mixed $actual, string $msg = '' ): void {
		if ( $expected !== $actual ) {
			throw new \RuntimeException( ( $msg ? $msg . ': ' : '' ) . 'Expected ' . var_export( $expected, true ) . ', got ' . var_export( $actual, true ) );
		}
	}

	function run_test( string $name, callable $fn ): void {
		global $passed, $failed;
		try {
			$fn();
			++$passed;
			echo "PASS $name\n";
		} catch ( \Throwable $e ) {
			++$failed;
			echo "FAIL $name: {$e->getMessage()}\n";
		}
	}

	function call_write( string $slug, array $input ): array|\WP_Error {
		$ability = $GLOBALS['abilities'][ 'openseo/' . $slug ];
		$perm    = ( $ability['permission_callback'] )();
		if ( true !== $perm ) {
			return $perm;
		}
		return ( $ability['execute_callback'] )( $input );
	}

	$reader_caps = array( 'read' => true, Permissions::CAP_READ => true );
	$writer_caps = array(
		'read'                          => true,
		Permissions::CAP_READ           => true,
		Permissions::CAP_CREATE_DRAFT   => true,
		Permissions::CAP_EDIT_DRAFT     => true,
		Permissions::CAP_EDIT_DRAFT_SEO => true,
	);

	run_test( 'Upgrade installs openseo_draft_writer without granting write caps to openseo_seo_reader', static function () use ( $reader_caps, $writer_caps ): void {
		$GLOBALS['roles']['openseo_seo_reader'] = new \WP_Role( $reader_caps );
		Permissions::install_role_and_caps();
		expect_same( $reader_caps, get_role( Permissions::ROLE_READER )->capabilities );
		expect_same( $writer_caps, get_role( Permissions::ROLE_DRAFT_WRITER )->capabilities );
		// Verify zero native WordPress editorial or admin caps exist on either role.
		foreach ( array( 'edit_posts', 'edit_pages', 'publish_posts', 'publish_pages', 'delete_posts', 'manage_options', 'unfiltered_html' ) as $cap ) {
			expect_same( false, isset( get_role( Permissions::ROLE_DRAFT_WRITER )->capabilities[ $cap ] ) );
		}
	} );

	run_test( 'Reader identity cannot access write server or invoke any draft-write ability', static function () use ( $reader_caps ): void {
		$GLOBALS['user_caps'] = $reader_caps;
		$access = Permissions::can_access_write_mcp_server();
		expect_same( true, $access instanceof \WP_Error );
		$res = call_write( 'create-draft-post', array( 'idempotency_key' => 'key-reader-denied-001', 'title' => 'T', 'content' => '<p>C</p>' ) );
		expect_same( true, $res instanceof \WP_Error );
		expect_same( 'openseo_forbidden', $res->code );
	} );

	run_test( 'Create draft post forces draft status, rejects forbidden args, preserves Arabic + Gutenberg, and replays idempotently', static function () use ( $writer_caps ): void {
		$GLOBALS['user_caps'] = $writer_caps;
		$GLOBALS['posts'][201] = new \WP_Post( 201, 'attachment', 'inherit', post_title: 'Cover' );

		// Reject forbidden status argument.
		$forbidden = call_write( 'create-draft-post', array(
			'idempotency_key' => 'key-forbid-status-001',
			'title'           => 'Bad',
			'content'         => '<p>Bad</p>',
			'status'          => 'publish',
		) );
		expect_same( true, $forbidden instanceof \WP_Error );
		expect_same( 'openseo_forbidden_argument', $forbidden->code );

		$content = "<!-- wp:paragraph -->\n<p>دليل تحسين محركات البحث مع نص واضح.</p>\n<!-- /wp:paragraph -->";
		$payload = array(
			'idempotency_key'   => 'key-create-post-ar-001',
			'title'             => 'مسودة عربية للسيو',
			'content'           => $content,
			'excerpt'           => 'ملخص المسودة',
			'slug'              => 'arabic-seo-draft',
			'category_ids'      => array( 5 ),
			'tag_ids'           => array( 9 ),
			'featured_media_id' => 201,
			'seo_metadata'      => array(
				'seo_plugin' => 'wordpress-seo',
				'patch'      => array(
					'seo_title'        => array( 'action' => 'set', 'value' => 'عنوان سيو عربي' ),
					'meta_description' => array( 'action' => 'set', 'value' => 'وصف ميتا للمسودة العربية' ),
					'robots'           => array( 'action' => 'set', 'value' => array( 'noindex', 'nofollow' ) ),
				),
			),
		);
		$first = call_write( 'create-draft-post', $payload );
		expect_same( false, $first['replayed'] );
		expect_same( 'draft', $first['status'] );
		expect_same( true, $first['readback_verified'] );
		expect_same( 'مسودة عربية للسيو', $first['title'] );
		expect_same( true, $first['seo_patch']['readback_verified'] );
		expect_same( array( 'robots' ), $first['seo_patch']['high_impact_changes'] );
		expect_same( '1', get_post_meta( $first['post_id'], '_openseo_managed_draft' ) );
		expect_same( $content, get_post( $first['post_id'] )->post_content );

		// Idempotent replay returns same post_id with zero duplicate drafts.
		$count_before = count( $GLOBALS['posts'] );
		$replay = call_write( 'create-draft-post', $payload );
		expect_same( true, $replay['replayed'] );
		expect_same( $first['post_id'], $replay['post_id'] );
		expect_same( $count_before, count( $GLOBALS['posts'] ) );

		// Reusing same idempotency_key with a different payload conflicts (409).
		$mutated = $payload;
		$mutated['title'] = 'Different title';
		$conflict = call_write( 'create-draft-post', $mutated );
		expect_same( true, $conflict instanceof \WP_Error );
		expect_same( 'openseo_idempotency_conflict', $conflict->code );
	} );

	run_test( 'Create draft page succeeds and enforces readable parent', static function () use ( $writer_caps ): void {
		$GLOBALS['user_caps'] = $writer_caps;
		$GLOBALS['posts'][300] = new \WP_Post( 300, 'page', 'publish', post_title: 'Parent Page' );
		$GLOBALS['posts'][301] = new \WP_Post( 301, 'page', 'private', post_title: 'Secret Parent' );

		$denied = call_write( 'create-draft-page', array(
			'idempotency_key' => 'key-page-secret-par-1',
			'title'           => 'Child',
			'content'         => '<p>Child</p>',
			'parent_id'       => 301,
		) );
		expect_same( true, $denied instanceof \WP_Error );
		expect_same( 'openseo_forbidden', $denied->code );

		$ok = call_write( 'create-draft-page', array(
			'idempotency_key' => 'key-page-valid-par-01',
			'title'           => 'Landing Draft',
			'content'         => '<p>Draft page body</p>',
			'parent_id'       => 300,
		) );
		expect_same( 'page', $ok['post_type'] );
		expect_same( 'draft', $ok['status'] );
		expect_same( 300, get_post( $ok['post_id'] )->post_parent );
	} );

	run_test( 'Published, scheduled, other-author, and Elementor drafts cannot be mutated', static function () use ( $writer_caps ): void {
		$GLOBALS['user_caps'] = $writer_caps;
		$GLOBALS['posts'][401] = new \WP_Post( 401, 'post', 'publish', post_title: 'Live Post', post_author: 7 );
		$GLOBALS['posts'][402] = new \WP_Post( 402, 'post', 'future', post_title: 'Scheduled', post_author: 7 );
		$GLOBALS['posts'][403] = new \WP_Post( 403, 'post', 'draft', post_title: 'Other Author', post_author: 99 );
		$GLOBALS['posts'][404] = new \WP_Post( 404, 'page', 'draft', post_title: 'Elementor Draft', post_author: 7, post_content: '<p>Fallback</p>' );
		$GLOBALS['post_meta'][404] = array(
			'_elementor_edit_mode' => 'builder',
			'_elementor_data'      => '[{"elType":"container","elements":[]}]',
		);

		foreach ( array( 401, 402 ) as $pid ) {
			$tok = Concurrency::compute_token( $GLOBALS['posts'][ $pid ] );
			$res = call_write( 'update-draft-content', array(
				'idempotency_key'            => 'key-deny-status-' . $pid . '-00',
				'post_id'                    => $pid,
				'expected_concurrency_token' => $tok,
				'title'                      => 'Hack',
			) );
			expect_same( true, $res instanceof \WP_Error );
			expect_same( 'openseo_published_immutable', $res->code );
		}

		$tok_other = Concurrency::compute_token( $GLOBALS['posts'][403] );
		$res_other = call_write( 'update-draft-content', array(
			'idempotency_key'            => 'key-deny-other-auth-01',
			'post_id'                    => 403,
			'expected_concurrency_token' => $tok_other,
			'title'                      => 'No',
		) );
		expect_same( 'openseo_forbidden', $res_other->code );

		$tok_el = Concurrency::compute_token( $GLOBALS['posts'][404] );
		$res_el_content = call_write( 'update-draft-content', array(
			'idempotency_key'            => 'key-deny-elementor-01',
			'post_id'                    => 404,
			'expected_concurrency_token' => $tok_el,
			'title'                      => 'Break Layout',
		) );
		expect_same( 'openseo_elementor_protected', $res_el_content->code );

		$res_el_seo = call_write( 'patch-draft-seo-metadata', array(
			'idempotency_key'            => 'key-deny-el-seo-00001',
			'post_id'                    => 404,
			'expected_concurrency_token' => $tok_el,
			'seo_plugin'                 => 'wordpress-seo',
			'patch'                      => array( 'seo_title' => array( 'action' => 'set', 'value' => 'Blocked' ) ),
		) );
		expect_same( 'openseo_elementor_protected', $res_el_seo->code );
	} );

	run_test( 'SEO-only change invalidates concurrency token and targeted content update works', static function () use ( $writer_caps ): void {
		$GLOBALS['user_caps'] = $writer_caps;
		$GLOBALS['posts'][500] = new \WP_Post( 500, 'post', 'draft', post_title: 'Concurrency Test', post_author: 7, post_content: '<p>Original paragraph with SEO guide mention.</p>' );
		$initial = call_write( 'get-draft-state', array( 'post_id' => 500 ) );
		expect_same( true, $initial['mutable_in_phase3'] );

		// Simulate native editor modifying ONLY Yoast SEO meta (no post revision change).
		update_post_meta( 500, '_yoast_wpseo_title', 'Manual Native Title' );
		$stale = call_write( 'update-draft-content', array(
			'idempotency_key'            => 'key-stale-seo-meta-01',
			'post_id'                    => 500,
			'expected_concurrency_token' => $initial['concurrency_token'],
			'targeted_replacements'      => array( array( 'find' => 'Original', 'replace' => 'Updated' ) ),
		) );
		expect_same( true, $stale instanceof \WP_Error );
		expect_same( 'openseo_conflict_stale_revision', $stale->code );

		// Re-fetch token and apply targeted replacement cleanly.
		$fresh = call_write( 'get-draft-state', array( 'post_id' => 500 ) );
		$ok = call_write( 'update-draft-content', array(
			'idempotency_key'            => 'key-fresh-update-0001',
			'post_id'                    => 500,
			'expected_concurrency_token' => $fresh['concurrency_token'],
			'targeted_replacements'      => array( array( 'find' => 'Original', 'replace' => 'Updated' ) ),
		) );
		expect_same( true, $ok['readback_verified'] );
		expect_same( '<p>Updated paragraph with SEO guide mention.</p>', $GLOBALS['posts'][500]->post_content );
	} );

	run_test( 'Internal links add/update/remove safely and reject external/XSS targets', static function () use ( $writer_caps ): void {
		$GLOBALS['user_caps'] = $writer_caps;
		$GLOBALS['posts'][600] = new \WP_Post( 600, 'post', 'draft', post_title: 'Links Draft', post_author: 7, post_content: '<!-- wp:paragraph --><p>اقرأ دليل السيو المتكامل الآن.</p><!-- /wp:paragraph -->' );
		$tok = Concurrency::compute_token( $GLOBALS['posts'][600] );

		$bad_ext = call_write( 'apply-draft-internal-links', array(
			'idempotency_key'            => 'key-link-ext-reject-1',
			'post_id'                    => 600,
			'expected_concurrency_token' => $tok,
			'operations'                 => array( array( 'op' => 'add_link', 'anchor_text' => 'دليل السيو', 'target_url' => 'https://evil.example/phish' ) ),
		) );
		expect_same( 'openseo_invalid_input', $bad_ext->code );

		$bad_xss = call_write( 'apply-draft-internal-links', array(
			'idempotency_key'            => 'key-link-xss-reject-1',
			'post_id'                    => 600,
			'expected_concurrency_token' => $tok,
			'operations'                 => array( array( 'op' => 'add_link', 'anchor_text' => 'دليل السيو', 'target_url' => 'javascript:alert(1)' ) ),
		) );
		expect_same( 'openseo_invalid_input', $bad_xss->code );

		$add = call_write( 'apply-draft-internal-links', array(
			'idempotency_key'            => 'key-link-add-valid-01',
			'post_id'                    => 600,
			'expected_concurrency_token' => $tok,
			'operations'                 => array( array( 'op' => 'add_link', 'anchor_text' => 'دليل السيو', 'target_url' => 'https://example.test/seo-guide/' ) ),
		) );
		expect_same( true, $add['readback_verified'] );
		expect_same( true, str_contains( $GLOBALS['posts'][600]->post_content, '<a href="https://example.test/seo-guide/">دليل السيو</a>' ) );

		$upd = call_write( 'apply-draft-internal-links', array(
			'idempotency_key'            => 'key-link-upd-valid-01',
			'post_id'                    => 600,
			'expected_concurrency_token' => $add['after_concurrency_token'],
			'operations'                 => array( array( 'op' => 'update_link', 'anchor_text' => 'دليل السيو', 'current_url' => 'https://example.test/seo-guide/', 'target_url' => 'https://example.test/new-guide/' ) ),
		) );
		expect_same( true, str_contains( $GLOBALS['posts'][600]->post_content, 'https://example.test/new-guide/' ) );

		$rem = call_write( 'apply-draft-internal-links', array(
			'idempotency_key'            => 'key-link-rem-valid-01',
			'post_id'                    => 600,
			'expected_concurrency_token' => $upd['after_concurrency_token'],
			'operations'                 => array( array( 'op' => 'remove_link', 'anchor_text' => 'دليل السيو', 'current_url' => 'https://example.test/new-guide/' ) ),
		) );
		expect_same( false, str_contains( $GLOBALS['posts'][600]->post_content, '<a ' ) );
		expect_same( true, str_contains( $GLOBALS['posts'][600]->post_content, 'دليل السيو' ) );
	} );

	run_test( 'Yoast patch preserves unrelated meta, validates clear, and receipt lookup enforces actor scope', static function () use ( $writer_caps ): void {
		$GLOBALS['user_caps'] = $writer_caps;
		$GLOBALS['posts'][700] = new \WP_Post( 700, 'post', 'draft', post_title: 'SEO Draft', post_author: 7 );
		$GLOBALS['post_meta'][700] = array(
			'_unrelated_key'      => 'preserve-me',
			'_yoast_wpseo_title'  => 'Old Title',
			'_yoast_wpseo_metadesc' => 'Old Desc',
		);
		$tok = Concurrency::compute_token( $GLOBALS['posts'][700] );

		$bad = call_write( 'patch-draft-seo-metadata', array(
			'idempotency_key'            => 'key-yoast-bad-field-1',
			'post_id'                    => 700,
			'expected_concurrency_token' => $tok,
			'seo_plugin'                 => 'wordpress-seo',
			'patch'                      => array( 'arbitrary_meta' => array( 'action' => 'set', 'value' => 'evil' ) ),
		) );
		expect_same( 'openseo_unsupported_seo_field', $bad->code );

		$patched = call_write( 'patch-draft-seo-metadata', array(
			'idempotency_key'            => 'key-yoast-patch-ok-01',
			'post_id'                    => 700,
			'expected_concurrency_token' => $tok,
			'seo_plugin'                 => 'wordpress-seo',
			'patch'                      => array(
				'seo_title'        => array( 'action' => 'set', 'value' => 'New Title' ),
				'meta_description' => array( 'action' => 'clear' ),
				'canonical_url'    => array( 'action' => 'set', 'value' => 'https://example.test/canonical/' ),
			),
		) );
		expect_same( true, $patched['readback_verified'] );
		expect_same( array( 'canonical_url' ), $patched['high_impact_changes'] );
		expect_same( 'preserve-me', get_post_meta( 700, '_unrelated_key' ) );
		expect_same( '', get_post_meta( 700, '_yoast_wpseo_metadesc' ) );

		// Receipt lookup works for actor 7 and hides receipt from actor 8.
		$found = call_write( 'get-mutation-receipt', array( 'idempotency_key' => 'key-yoast-patch-ok-01' ) );
		expect_same( true, $found['found'] );
		$GLOBALS['user_id'] = 8;
		$hidden = call_write( 'get-mutation-receipt', array( 'idempotency_key' => 'key-yoast-patch-ok-01' ) );
		expect_same( false, $hidden['found'] );
		$GLOBALS['user_id'] = 7;

		// Multisite non-member denied even with writer caps.
		$GLOBALS['multisite']  = true;
		$GLOBALS['user_blogs'] = array( 2 );
		expect_same( true, Permissions::can_access_write_mcp_server() instanceof \WP_Error );
		$GLOBALS['multisite']  = false;
		$GLOBALS['user_blogs'] = array( 1 );
	} );

	run_test( 'Native WP _edit_lock blocks mutations and non-transactional storage fails closed', static function () use ( $writer_caps ): void {
		$GLOBALS['user_caps'] = $writer_caps;
		$GLOBALS['posts'][800] = new \WP_Post( 800, 'post', 'draft', post_title: 'Locked Draft', post_author: 7, post_content: '<p>Locked body with anchor text.</p>' );
		$tok = Concurrency::compute_token( $GLOBALS['posts'][800] );

		// Simulate another WP Admin user (ID 1) actively editing this draft.
		update_post_meta( 800, '_edit_lock', time() . ':1' );
		$state = call_write( 'get-draft-state', array( 'post_id' => 800 ) );
		expect_same( true, $state['native_editor_lock_active'] );
		expect_same( false, $state['mutable_in_phase3'] );

		$blocked_content = call_write( 'update-draft-content', array(
			'idempotency_key'            => 'key-editor-lock-cnt-1',
			'post_id'                    => 800,
			'expected_concurrency_token' => $tok,
			'title'                      => 'Should Fail',
		) );
		expect_same( true, $blocked_content instanceof \WP_Error );
		expect_same( 'openseo_editor_lock_active', $blocked_content->code );

		$blocked_seo = call_write( 'patch-draft-seo-metadata', array(
			'idempotency_key'            => 'key-editor-lock-seo-1',
			'post_id'                    => 800,
			'expected_concurrency_token' => $tok,
			'seo_plugin'                 => 'wordpress-seo',
			'patch'                      => array( 'seo_title' => array( 'action' => 'set', 'value' => 'Blocked' ) ),
		) );
		expect_same( true, $blocked_seo instanceof \WP_Error );
		expect_same( 'openseo_editor_lock_active', $blocked_seo->code );

		// Own expired lock does not block.
		update_post_meta( 800, '_edit_lock', ( time() - 300 ) . ':1' );
		$unlocked = call_write( 'get-draft-state', array( 'post_id' => 800 ) );
		expect_same( false, $unlocked['native_editor_lock_active'] );

		// Non-transactional storage engine fails closed.
		Concurrency::set_test_transactional_storage_override( false );
		$blocked_engine = call_write( 'update-draft-content', array(
			'idempotency_key'            => 'key-non-innodb-deny-1',
			'post_id'                    => 800,
			'expected_concurrency_token' => $tok,
			'title'                      => 'Should Fail Engine',
		) );
		Concurrency::set_test_transactional_storage_override( null );
		expect_same( true, $blocked_engine instanceof \WP_Error );
		expect_same( 'openseo_non_transactional_storage', $blocked_engine->code );
		expect_same( 'Locked Draft', $GLOBALS['posts'][800]->post_title );
		delete_post_meta( 800, '_edit_lock' );
	} );

	run_test( 'Optional SEO fields with unmanaged companion keys are disabled for writes', static function () use ( $writer_caps ): void {
		$GLOBALS['user_caps'] = $writer_caps;
		$GLOBALS['posts'][801] = new \WP_Post( 801, 'post', 'draft', post_title: 'SEO Allowlist Draft', post_author: 7 );
		$tok = Concurrency::compute_token( $GLOBALS['posts'][801] );

		foreach ( array( 'og_image', 'twitter_title', 'twitter_description' ) as $disabled_field ) {
			$res = call_write( 'patch-draft-seo-metadata', array(
				'idempotency_key'            => 'key-disabled-seo-' . str_replace( '_', '-', $disabled_field ),
				'post_id'                    => 801,
				'expected_concurrency_token' => $tok,
				'seo_plugin'                 => 'wordpress-seo',
				'patch'                      => array(
					$disabled_field => array( 'action' => 'set', 'value' => 'https://example.test/img.jpg' ),
				),
			) );
			expect_same( true, $res instanceof \WP_Error, $disabled_field );
			expect_same( 'openseo_unsupported_seo_field', $res->code, $disabled_field );
		}
	} );

	echo "$passed passed, $failed failed\n";
	exit( $failed > 0 ? 1 : 0 );
}
