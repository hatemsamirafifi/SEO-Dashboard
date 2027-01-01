<?php
/**
 * Plugin Name: OpenSEO Phase 0 Test Fixtures
 * Description: Development-only test fixtures for SAM WordPress MCP Phase 0 validation (CPT + minimal read-only role). Never deploy to production.
 * Version: 0.1.0
 * Author: OpenSEO Phase 0 Harness
 */

if (!defined('ABSPATH')) {
    exit;
}

/**
 * Register a public, REST-enabled custom post type for Phase 0 CPT read tests.
 */
add_action('init', static function (): void {
    register_post_type('seo_guide', [
        'labels' => [
            'name'          => 'SEO Guides',
            'singular_name' => 'SEO Guide',
        ],
        'public'              => true,
        'show_ui'             => true,
        'show_in_rest'        => true,
        'has_archive'         => true,
        'rewrite'             => ['slug' => 'seo-guides'],
        'supports'            => ['title', 'editor', 'excerpt', 'thumbnail', 'revisions', 'custom-fields'],
        'capability_type'     => 'post',
    ]);

    // Ensure a strictly read-only role exists for Phase 0 tests.
    // Note: intentionally grants ONLY `read` (no edit_posts, publish_posts,
    // delete_posts, upload_files, manage_options, activate_plugins, etc.).
    if (is_blog_installed() && !get_role('sam_seo_reader')) {
        add_role('sam_seo_reader', 'SAM SEO Reader (Phase 0)', [
            'read' => true,
        ]);
    }
});

/**
 * Expose minimal Yoast / Rank Math SEO meta keys via REST strictly for read-only
 * comparison probes inside the disposable local Phase 0 harness.
 * Write attempts remain blocked for non-edit_posts roles by WordPress auth.
 */
add_action('init', static function (): void {
    $keys = [
        '_yoast_wpseo_title',
        '_yoast_wpseo_metadesc',
        '_yoast_wpseo_focuskw',
        '_yoast_wpseo_canonical',
        '_yoast_wpseo_meta-robots-noindex',
        '_yoast_wpseo_meta-robots-nofollow',
        '_yoast_wpseo_opengraph-title',
        '_yoast_wpseo_opengraph-description',
        'rank_math_title',
        'rank_math_description',
        'rank_math_focus_keyword',
        'rank_math_canonical_url',
        'rank_math_robots',
        'rank_math_facebook_title',
        'rank_math_facebook_description',
        '_elementor_edit_mode',
    ];
    foreach ($keys as $meta_key) {
        register_post_meta('', $meta_key, [
            'single'            => true,
            'type'              => $meta_key === 'rank_math_robots' ? 'array' : 'string',
            'show_in_rest'      => true,
            'auth_callback'     => static function ($allowed, $key, $post_id) {
                return current_user_can('edit_post', $post_id);
            },
        ]);
    }
}, 20);
