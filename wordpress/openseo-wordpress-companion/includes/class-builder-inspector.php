<?php

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Builder_Inspector {
	private const MAX_CONTENT_BYTES = 262144;
	private const MAX_ELEMENTOR_BYTES = 1048576;
	private const MAX_ELEMENTS = 5000;
	private const MAX_DEPTH = 32;
	private const BLOCK_MARKER = '~<!--\s+(/?)wp:([a-z0-9_-]+(?:/[a-z0-9_-]+)?)(?=\s|/-->)(.*?)-->~s';

	public static function detect_installed_builders(): array {
		return array(
			'elementor' => array(
				'detected' => defined( 'ELEMENTOR_VERSION' ) || ( function_exists( 'did_action' ) && did_action( 'elementor/loaded' ) > 0 ),
				'version'  => defined( 'ELEMENTOR_VERSION' ) ? (string) ELEMENTOR_VERSION : null,
			),
		);
	}

	public static function inspect_post( object $post ): array {
		$id          = (int) $post->ID;
		$mode        = get_post_meta( $id, '_elementor_edit_mode', true );
		$version     = get_post_meta( $id, '_elementor_version', true );
		$data        = get_post_meta( $id, '_elementor_data', true );
		$raw         = (string) ( $post->post_content ?? '' );
		$content     = Stored_Content::prefix( $raw, self::MAX_CONTENT_BYTES );
		// Treat malformed or legacy stored layouts as owned, even with Elementor deactivated.
		$has_data    = ! in_array( is_string( $data ) ? trim( $data ) : $data, array( '', '[]', 'null', null, array() ), true );
		$limitations = array();
		$widgets     = null;
		$types       = array();

		if ( $has_data && is_string( $data ) && strlen( $data ) <= self::MAX_ELEMENTOR_BYTES ) {
			$tree = json_decode( $data, false, self::MAX_DEPTH * 2 + 2 );
			if ( JSON_ERROR_NONE === json_last_error() && array() === $tree ) {
				$has_data = false;
			} elseif ( JSON_ERROR_NONE === json_last_error() && is_array( $tree ) ) {
				$widgets = 0;
				$budget  = self::MAX_ELEMENTS;
				if ( ! self::count_elements( $tree, 1, $budget, $widgets, $types ) ) {
					$widgets = null;
					$types   = array();
				}
			}
		}

		$managed = 'builder' === $mode || $has_data;
		if ( $managed ) {
			$limitations[] = 'Elementor owns this layout. Generic content editing could damage it.';
		}
		if ( $has_data && null === $widgets ) {
			$limitations[] = 'Elementor layout data is malformed, unsupported, or exceeds the inspection limits.';
		}

		$blocks = self::inspect_blocks( $content );
		$unsupported = ! $blocks['complete'] || $content !== $raw
			|| ! in_array( $mode, array( '', null, 'default', 'builder' ), true )
			|| 1 === preg_match( '~(?<!\[)\[/?[a-z][a-z0-9_:-]*(?=[\s/\]])~i', $content );
		if ( $unsupported || $blocks['has_custom'] ) {
			$limitations[] = 'Custom blocks, shortcode-like markup, and unsupported or incomplete structures require manual review.';
		}

		$builder = 'classic';
		if ( $managed ) {
			$builder = 'elementor';
		} elseif ( $blocks['has_blocks'] ) {
			$builder = 'gutenberg';
		} elseif ( $unsupported ) {
			$builder = 'unknown';
		}

		return array(
			'post_id'                       => $id,
			'builder'                       => $builder,
			'is_elementor_managed'          => $managed,
			'elementor'                     => array(
				'detected'      => self::detect_installed_builders()['elementor']['detected'] || $managed,
				'edit_mode'     => is_string( $mode ) && in_array( $mode, array( 'builder', 'default' ), true ) ? $mode : null,
				'version'       => is_string( $version ) && preg_match( '~\A[0-9][a-z0-9.+-]{0,39}\z~i', $version ) ? $version : null,
				'has_data'      => $has_data,
				'widget_count'  => $widgets,
				'element_types' => array_keys( $types ),
			),
			'gutenberg'                     => array(
				'has_blocks'          => $blocks['has_blocks'],
				'block_count'         => count( $blocks['names'] ),
				'block_names'         => array_values( array_unique( $blocks['names'] ) ),
				'unknown_block_names' => $blocks['unknown_names'],
			),
			'safe_for_generic_content_edit' => ! $managed && ! $unsupported && ! $blocks['has_custom'],
			'limitations'                   => $limitations,
			'content_format_notes'          => 'Inspection reports stored structure only. Editing suitability is informational.',
		);
	}

	public static function assert_safe_for_draft_mutation( object $post, string $mutation_kind ): bool|\WP_Error {
		$inspection = self::inspect_post( $post );
		if ( ! empty( $inspection['is_elementor_managed'] ) ) {
			return new \WP_Error(
				'openseo_elementor_protected',
				__( 'Elementor-managed content is protected from automated mutations in Phase 3.', 'openseo-wordpress-companion' ),
				array( 'status' => 409 )
			);
		}

		if ( in_array( $mutation_kind, array( 'content', 'links' ), true ) && empty( $inspection['safe_for_generic_content_edit'] ) ) {
			return new \WP_Error(
				'openseo_builder_protected',
				__( 'This draft contains custom blocks, shortcodes, or unsupported structures and cannot be edited automatically.', 'openseo-wordpress-companion' ),
				array( 'status' => 409 )
			);
		}

		return true;
	}

	private static function count_elements( array $elements, int $depth, int &$budget, int &$widgets, array &$types ): bool {
		if ( $depth > self::MAX_DEPTH ) {
			return false;
		}
		foreach ( $elements as $element ) {
			if ( --$budget < 0 || ! is_object( $element ) || ! is_string( $element->elType ?? null )
				|| ! preg_match( '~\A[a-z][a-z0-9_-]{0,39}\z~', $element->elType )
				|| ( property_exists( $element, 'elements' ) && ! is_array( $element->elements ) ) ) {
				return false;
			}
			$types[ $element->elType ] = true;
			$widgets += (int) ( 'widget' === $element->elType );
			if ( ! empty( $element->elements ) && ! self::count_elements( $element->elements, $depth + 1, $budget, $widgets, $types ) ) {
				return false;
			}
		}

		return true;
	}

	private static function inspect_blocks( string $content ): array {
		preg_match_all( self::BLOCK_MARKER, $content, $matches, PREG_SET_ORDER );
		$has_blocks = ! empty( $matches ) || ( function_exists( 'has_blocks' ) && has_blocks( $content ) );
		$names      = array();
		$stack      = array();
		$complete   = preg_match_all( '~<!--\s*/?wp:~', $content ) === count( $matches );
		foreach ( $matches as $match ) {
			$name = str_contains( $match[2], '/' ) ? $match[2] : 'core/' . $match[2];
			if ( '/' === $match[1] ) {
				$complete = ( array_pop( $stack ) === $name && '' === trim( $match[3] ) ) && $complete;
				continue;
			}
			$names[] = $name;
			$attributes = rtrim( $match[3] );
			if ( ! str_ends_with( $attributes, '/' ) ) {
				$stack[] = $name;
			}
			$json = trim( rtrim( $attributes, '/' ) );
			if ( '' !== $json && ! is_object( json_decode( $json, false, self::MAX_DEPTH ) ) ) {
				$complete = false;
			}
			if ( count( $stack ) > self::MAX_DEPTH || count( $names ) >= self::MAX_ELEMENTS ) {
				$complete = false;
				break;
			}
		}
		$complete = $complete && empty( $stack );

		if ( $has_blocks && $complete && function_exists( 'parse_blocks' ) ) {
			$parsed = array();
			$budget = self::MAX_ELEMENTS;
			$complete = self::collect_block_names( parse_blocks( $content ), 1, $budget, $parsed ) && $parsed === $names;
		}

		$registry   = class_exists( '\WP_Block_Type_Registry' ) ? \WP_Block_Type_Registry::get_instance() : null;
		$unknown    = array();
		$has_custom = false;
		foreach ( array_unique( $names ) as $name ) {
			$core = str_starts_with( $name, 'core/' );
			$registered = $registry ? $registry->is_registered( $name ) : $core;
			if ( ! $registered ) {
				$unknown[] = $name;
			}
			$has_custom = $has_custom || ! $core || ! $registered;
		}

		return array(
			'has_blocks'    => $has_blocks,
			'names'         => $names,
			'unknown_names' => $unknown,
			'has_custom'    => $has_custom,
			'complete'      => $complete,
		);
	}

	private static function collect_block_names( array $blocks, int $depth, int &$budget, array &$names ): bool {
		foreach ( $blocks as $block ) {
			if ( $depth > self::MAX_DEPTH || --$budget < 0 ) {
				return false;
			}
			if ( isset( $block['blockName'] ) ) {
				$names[] = $block['blockName'];
			}
			if ( ! empty( $block['innerBlocks'] ) && ! self::collect_block_names( $block['innerBlocks'], $depth + 1, $budget, $names ) ) {
				return false;
			}
		}

		return true;
	}
}
