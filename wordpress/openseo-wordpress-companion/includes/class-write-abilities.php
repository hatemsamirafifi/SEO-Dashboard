<?php
/**
 * Approval-controlled draft-only WordPress write, concurrency, and receipt abilities.
 *
 * @package OpenSEO\WordPressCompanion
 */

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Write_Abilities {
	private const FORBIDDEN_INPUT_KEYS = array(
		'status', 'post_status', 'post_date', 'post_date_gmt', 'post_author',
		'id', 'ID', 'meta', 'meta_input', 'post_type', 'post_password', 'comment_status', 'ping_status',
	);

	private const MAX_CONTENT_BYTES = 131072;
	private const MAX_TITLE_CHARS   = 250;
	private const MAX_EXCERPT_BYTES = 8192;
	private const MAX_LINK_OPS      = 20;
	private const MAX_REPLACEMENTS  = 20;

	public static function register_all(): void {
		$id     = array( 'type' => 'integer', 'minimum' => 1 );
		$key    = array( 'type' => 'string', 'minLength' => 16, 'maxLength' => 128 );
		$token  = array( 'type' => 'string', 'minLength' => 64, 'maxLength' => 64 );
		$text   = array( 'type' => 'string' );
		$ids    = array( 'type' => 'array', 'items' => $id, 'maxItems' => 50 );
		$seo_op = array(
			'type'                 => 'object',
			'additionalProperties' => false,
			'required'             => array( 'action' ),
			'properties'           => array(
				'action' => array( 'type' => 'string', 'enum' => array( 'set', 'clear' ) ),
				'value'  => array( 'type' => array( 'string', 'array', 'null' ), 'items' => $text ),
			),
		);
		$seo_patch = array(
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties'           => array_fill_keys( Seo_Adapter_Manager::WRITABLE_FIELDS, $seo_op ),
		);
		$seo_bundle = array(
			'type'                 => 'object',
			'additionalProperties' => false,
			'required'             => array( 'seo_plugin', 'patch' ),
			'properties'           => array(
				'seo_plugin' => array( 'type' => 'string', 'enum' => array( 'wordpress-seo', 'seo-by-rank-math' ) ),
				'patch'      => $seo_patch,
			),
		);

		self::register(
			'create-draft-post',
			'Create draft post',
			'Create a new unpublished draft post (server forces post_status=draft).',
			array(
				'idempotency_key'   => $key,
				'title'             => array( 'type' => 'string', 'minLength' => 1, 'maxLength' => self::MAX_TITLE_CHARS ),
				'content'           => array( 'type' => 'string', 'maxLength' => self::MAX_CONTENT_BYTES ),
				'excerpt'           => array( 'type' => 'string', 'maxLength' => self::MAX_EXCERPT_BYTES ),
				'slug'              => array( 'type' => 'string', 'maxLength' => 200 ),
				'category_ids'      => $ids,
				'tag_ids'           => $ids,
				'featured_media_id' => $id,
				'seo_metadata'      => $seo_bundle,
			),
			array( 'idempotency_key', 'title', 'content' ),
			false,
			static fn() => Permissions::can_create_draft( 'post' )
		);

		self::register(
			'create-draft-page',
			'Create draft page',
			'Create a new unpublished draft page (server forces post_status=draft).',
			array(
				'idempotency_key'   => $key,
				'title'             => array( 'type' => 'string', 'minLength' => 1, 'maxLength' => self::MAX_TITLE_CHARS ),
				'content'           => array( 'type' => 'string', 'maxLength' => self::MAX_CONTENT_BYTES ),
				'excerpt'           => array( 'type' => 'string', 'maxLength' => self::MAX_EXCERPT_BYTES ),
				'slug'              => array( 'type' => 'string', 'maxLength' => 200 ),
				'parent_id'         => $id,
				'featured_media_id' => $id,
				'seo_metadata'      => $seo_bundle,
			),
			array( 'idempotency_key', 'title', 'content' ),
			false,
			static fn() => Permissions::can_create_draft( 'page' )
		);

		self::register(
			'get-draft-state',
			'Get draft state',
			'Retrieve revision, concurrency token, builder ownership, and Phase 3 mutability for one post or page.',
			array( 'post_id' => $id ),
			array( 'post_id' ),
			true,
			static fn() => Permissions::can_access_write_mcp_server()
		);

		self::register(
			'update-draft-content',
			'Update draft content',
			'Update an authorized unpublished draft with server-enforced concurrency token and Elementor protection.',
			array(
				'idempotency_key'            => $key,
				'post_id'                    => $id,
				'expected_concurrency_token' => $token,
				'title'                      => array( 'type' => 'string', 'minLength' => 1, 'maxLength' => self::MAX_TITLE_CHARS ),
				'content'                    => array( 'type' => 'string', 'maxLength' => self::MAX_CONTENT_BYTES ),
				'excerpt'                    => array( 'type' => 'string', 'maxLength' => self::MAX_EXCERPT_BYTES ),
				'slug'                       => array( 'type' => 'string', 'maxLength' => 200 ),
				'category_ids'               => $ids,
				'tag_ids'                    => $ids,
				'featured_media_id'          => array( 'type' => array( 'integer', 'null' ), 'minimum' => 1 ),
				'targeted_replacements'      => array(
					'type'     => 'array',
					'maxItems' => self::MAX_REPLACEMENTS,
					'items'    => array(
						'type'                 => 'object',
						'additionalProperties' => false,
						'required'             => array( 'find', 'replace' ),
						'properties'           => array(
							'find'    => array( 'type' => 'string', 'minLength' => 1, 'maxLength' => 4000 ),
							'replace' => array( 'type' => 'string', 'maxLength' => 4000 ),
						),
					),
				),
			),
			array( 'idempotency_key', 'post_id', 'expected_concurrency_token' ),
			false,
			static fn() => Permissions::can_access_write_mcp_server()
		);

		self::register(
			'patch-draft-seo-metadata',
			'Patch draft SEO metadata',
			'Patch allowlisted Yoast SEO or Rank Math metadata on an authorized unpublished draft with readback verification.',
			array(
				'idempotency_key'            => $key,
				'post_id'                    => $id,
				'expected_concurrency_token' => $token,
				'seo_plugin'                 => array( 'type' => 'string', 'enum' => array( 'wordpress-seo', 'seo-by-rank-math' ) ),
				'patch'                      => $seo_patch,
			),
			array( 'idempotency_key', 'post_id', 'expected_concurrency_token', 'seo_plugin', 'patch' ),
			false,
			static fn() => Permissions::can_access_write_mcp_server()
		);

		self::register(
			'apply-draft-internal-links',
			'Apply draft internal links',
			'Apply targeted internal-link additions, updates, or removals on an authorized unpublished draft.',
			array(
				'idempotency_key'            => $key,
				'post_id'                    => $id,
				'expected_concurrency_token' => $token,
				'operations'                 => array(
					'type'     => 'array',
					'minItems' => 1,
					'maxItems' => self::MAX_LINK_OPS,
					'items'    => array(
						'type'                 => 'object',
						'additionalProperties' => false,
						'required'             => array( 'op', 'anchor_text' ),
						'properties'           => array(
							'op'           => array( 'type' => 'string', 'enum' => array( 'add_link', 'update_link', 'remove_link' ) ),
							'anchor_text'  => array( 'type' => 'string', 'minLength' => 1, 'maxLength' => 300 ),
							'target_url'   => array( 'type' => 'string', 'maxLength' => 500 ),
							'current_url'  => array( 'type' => 'string', 'maxLength' => 500 ),
							'rel'          => array( 'type' => 'string', 'maxLength' => 100 ),
						),
					),
				),
			),
			array( 'idempotency_key', 'post_id', 'expected_concurrency_token', 'operations' ),
			false,
			static fn() => Permissions::can_access_write_mcp_server()
		);

		self::register(
			'get-mutation-receipt',
			'Get mutation receipt',
			'Retrieve one durable mutation receipt by idempotency key for reconciliation.',
			array( 'idempotency_key' => $key ),
			array( 'idempotency_key' ),
			true,
			static fn() => Permissions::can_access_write_mcp_server()
		);

		self::register(
			'list-mutation-receipts',
			'List mutation receipts',
			'List recent durable mutation receipts for the authenticated actor on this site.',
			array(
				'page'     => array( 'type' => 'integer', 'minimum' => 1, 'default' => 1 ),
				'per_page' => array( 'type' => 'integer', 'minimum' => 1, 'maximum' => 50, 'default' => 20 ),
			),
			array(),
			true,
			static fn() => Permissions::can_access_write_mcp_server()
		);
	}

	private static function register(
		string $name,
		string $label,
		string $description,
		array $properties,
		array $required,
		bool $readonly,
		callable $permission_callback
	): void {
		$callback = array( self::class, str_replace( '-', '_', $name ) );
		Ability_Registry::register_write(
			'openseo/' . $name,
			static function ( string $slug ) use ( $label, $description, $properties, $required, $readonly, $permission_callback, $callback ): void {
				wp_register_ability(
					$slug,
					array(
						'label'               => $label,
						'description'         => $description,
						'category'            => 'openseo-write',
						'input_schema'        => array(
							'type'                 => 'object',
							'properties'           => $properties,
							'required'             => $required,
							'additionalProperties' => false,
						),
						'output_schema'       => array( 'type' => 'object' ),
						'permission_callback' => $permission_callback,
						'execute_callback'    => static function ( ?array $input = null ) use ( $permission_callback, $callback ): array|\WP_Error {
							$access = $permission_callback();
							if ( true !== $access ) {
								return $access;
							}
							$payload = $input ?? array();
							foreach ( self::FORBIDDEN_INPUT_KEYS as $forbidden ) {
								if ( array_key_exists( $forbidden, $payload ) ) {
									return self::error(
										'openseo_forbidden_argument',
										sprintf( /* translators: %s: field name */ __( 'Argument "%s" is not allowed on OpenSEO draft abilities.', 'openseo-wordpress-companion' ), $forbidden ),
										400
									);
								}
							}
							$result = $callback( $payload );
							return $result instanceof \WP_Error ? $result : array( 'contract_version' => OPENSEO_WP_COMPANION_CONTRACT_VERSION ) + $result;
						},
						'meta'                => array(
							'mcp'          => array( 'public' => true, 'type' => 'tool' ),
							'annotations'  => array(
								'readonly'    => $readonly,
								'destructive' => false,
								'idempotent'  => true,
							),
							'show_in_rest' => false,
						),
					)
				);
			}
		);
	}

	private static function create_draft_post( array $input ): array|\WP_Error {
		return self::create_draft_common( 'post', 'openseo/create-draft-post', $input );
	}

	private static function create_draft_page( array $input ): array|\WP_Error {
		return self::create_draft_common( 'page', 'openseo/create-draft-page', $input );
	}

	private static function create_draft_common( string $post_type, string $ability_slug, array $input ): array|\WP_Error {
		$access = Permissions::can_create_draft( $post_type );
		if ( true !== $access ) {
			return $access;
		}
		if ( ! isset( $input['idempotency_key'], $input['title'], $input['content'] )
			|| ! is_string( $input['idempotency_key'] ) || ! is_string( $input['title'] ) || ! is_string( $input['content'] ) ) {
			return self::error( 'openseo_invalid_input', 'Provide idempotency_key, title, and content.', 400 );
		}

		$title = trim( $input['title'] );
		if ( '' === $title || strlen( $title ) > self::MAX_TITLE_CHARS * 4 ) {
			return self::error( 'openseo_invalid_input', 'Provide a non-empty draft title.', 400 );
		}
		if ( strlen( $input['content'] ) > self::MAX_CONTENT_BYTES ) {
			return self::error( 'openseo_invalid_input', 'Draft content exceeds the size limit.', 400 );
		}

		$seo_bundle = $input['seo_metadata'] ?? null;
		if ( null !== $seo_bundle ) {
			if ( ! Permissions::can_edit_draft_seo_scope() ) {
				return self::error( 'openseo_forbidden', 'SEO metadata writes require openseo_mcp_edit_draft_seo.', 403 );
			}
			if ( ! is_array( $seo_bundle ) || ! isset( $seo_bundle['seo_plugin'], $seo_bundle['patch'] )
				|| ! is_string( $seo_bundle['seo_plugin'] ) || ! is_array( $seo_bundle['patch'] ) ) {
				return self::error( 'openseo_invalid_input', 'Provide valid seo_metadata with seo_plugin and patch.', 400 );
			}
			$seo_check = Seo_Adapter_Manager::validate_patch( $seo_bundle['seo_plugin'], $seo_bundle['patch'] );
			if ( $seo_check instanceof \WP_Error ) {
				return $seo_check;
			}
		}

		$validated_refs = self::validate_references( $post_type, $input );
		if ( $validated_refs instanceof \WP_Error ) {
			return $validated_refs;
		}

		$payload_hash = hash( 'sha256', Concurrency::canonical_json( array( 'post_type' => $post_type ) + $input ) );
		$claim        = Receipt_Store::claim( $input['idempotency_key'], get_current_user_id(), $ability_slug, null, $payload_hash );
		if ( $claim instanceof \WP_Error ) {
			return $claim;
		}
		if ( 'replay' === $claim['state'] ) {
			return array(
				'replayed' => true,
				'receipt'  => $claim['receipt'],
			) + ( is_array( $claim['receipt']['receipt'] ?? null ) ? $claim['receipt']['receipt'] : array() );
		}

		$sanitized_content = self::sanitize_content( $input['content'] );
		$postarr           = array(
			'post_type'    => $post_type,
			'post_status'  => 'draft', // Server ALWAYS forces draft status.
			'post_author'  => get_current_user_id(),
			'post_title'   => sanitize_text_field( $title ),
			'post_content' => $sanitized_content,
			'post_excerpt' => isset( $input['excerpt'] ) && is_string( $input['excerpt'] ) ? sanitize_textarea_field( $input['excerpt'] ) : '',
		);
		if ( isset( $input['slug'] ) && is_string( $input['slug'] ) && '' !== trim( $input['slug'] ) ) {
			$postarr['post_name'] = sanitize_title( $input['slug'] );
		}
		if ( isset( $validated_refs['parent_id'] ) ) {
			$postarr['post_parent'] = $validated_refs['parent_id'];
		}
		if ( isset( $validated_refs['category_ids'] ) ) {
			$postarr['post_category'] = $validated_refs['category_ids'];
		}

		$post_id = wp_insert_post( wp_slash( $postarr ), true );
		if ( $post_id instanceof \WP_Error || (int) $post_id <= 0 ) {
			$code = $post_id instanceof \WP_Error ? $post_id->get_error_code() : 'openseo_insert_failed';
			Receipt_Store::complete_failure( $input['idempotency_key'], $code );
			return self::error( $code, 'Failed to create draft object.', 500 );
		}
		$post_id = (int) $post_id;
		update_post_meta( $post_id, '_openseo_managed_draft', '1' );

		if ( isset( $validated_refs['tag_ids'] ) ) {
			wp_set_post_terms( $post_id, $validated_refs['tag_ids'], 'post_tag', false );
		}
		if ( isset( $validated_refs['featured_media_id'] ) && function_exists( 'set_post_thumbnail' ) ) {
			set_post_thumbnail( $post_id, $validated_refs['featured_media_id'] );
		}

		$post       = get_post( $post_id );
		$seo_result = null;
		if ( $post && null !== $seo_bundle ) {
			$seo_result = Seo_Adapter_Manager::patch_post( $post, $seo_bundle['seo_plugin'], $seo_bundle['patch'] );
			if ( $seo_result instanceof \WP_Error ) {
				Receipt_Store::complete_failure( $input['idempotency_key'], $seo_result->get_error_code(), array( 'post_id' => $post_id ) );
				return $seo_result;
			}
			$post = get_post( $post_id );
		}

		if ( ! $post ) {
			Receipt_Store::complete_failure( $input['idempotency_key'], 'openseo_readback_failed' );
			return self::error( 'openseo_readback_failed', 'Draft was created but could not be read back.', 500 );
		}

		$snapshot = Concurrency::snapshot( $post );
		$response = array(
			'replayed'                => false,
			'post_id'                 => $post_id,
			'post_type'               => (string) $post->post_type,
			'status'                  => (string) $post->post_status,
			'title'                   => (string) $post->post_title,
			'slug'                    => (string) $post->post_name,
			'url'                     => (string) get_permalink( $post ),
			'after_concurrency_token' => $snapshot['concurrency_token'],
			'seo_patch'               => $seo_result,
			'readback_verified'       => 'draft' === $post->post_status,
			'idempotency_key'         => $input['idempotency_key'],
		);
		Receipt_Store::complete_success( $input['idempotency_key'], $post_id, (string) $snapshot['concurrency_token'], $response );
		$response['receipt'] = Receipt_Store::get_by_key_for_actor( $input['idempotency_key'], get_current_user_id() );
		return $response;
	}

	private static function get_draft_state( array $input ): array|\WP_Error {
		$post = get_post( (int) ( $input['post_id'] ?? 0 ) );
		if ( ! $post ) {
			return self::error( 'openseo_not_found', 'Content object was not found.', 404 );
		}
		$can_read = Permissions::can_read_post( $post );
		if ( true !== $can_read ) {
			return $can_read;
		}
		$snapshot = Concurrency::snapshot( $post );
		$is_draft = 'draft' === $post->post_status;
		$managed  = ! empty( $snapshot['builder']['is_elementor_managed'] );
		$locked   = ! empty( $snapshot['native_editor_lock_active'] );
		$mutable  = $is_draft
			&& ! $locked
			&& Permissions::is_writable_post_type( (string) $post->post_type )
			&& ! $managed
			&& ( true === Permissions::can_edit_draft( $post ) || true === Permissions::can_edit_draft_seo( $post ) );
		return $snapshot + array(
			'mutable_in_phase3' => $mutable,
			'proposal_only'     => ! $is_draft,
		);
	}

	private static function update_draft_content( array $input ): array|\WP_Error {
		$post_id = (int) ( $input['post_id'] ?? 0 );
		$key     = (string) ( $input['idempotency_key'] ?? '' );
		$token   = (string) ( $input['expected_concurrency_token'] ?? '' );

		$payload_hash = hash( 'sha256', Concurrency::canonical_json( $input ) );
		$existing     = Receipt_Store::get_by_key_for_actor( $key, get_current_user_id() );
		if ( null !== $existing ) {
			$replay = Receipt_Store::claim( $key, get_current_user_id(), 'openseo/update-draft-content', $post_id, $payload_hash );
			if ( $replay instanceof \WP_Error ) {
				return $replay;
			}
			return array( 'replayed' => true, 'receipt' => $replay['receipt'] ) + ( is_array( $replay['receipt']['receipt'] ?? null ) ? $replay['receipt']['receipt'] : array() );
		}

		return Concurrency::with_atomic_post_transaction(
			$post_id,
			static function ( callable $defer_post_commit ) use ( $post_id, $key, $token, $input, $payload_hash ): array|\WP_Error {
				$post = get_post( $post_id );
				if ( ! $post ) {
					return self::error( 'openseo_not_found', 'Draft was not found.', 404 );
				}
				$access = Permissions::can_edit_draft( $post );
				if ( true !== $access ) {
					return $access;
				}
				$builder_ok = Builder_Inspector::assert_safe_for_draft_mutation( $post, 'content' );
				if ( true !== $builder_ok ) {
					return $builder_ok;
				}

				$before = Concurrency::snapshot( $post );
				if ( ! hash_equals( (string) $before['concurrency_token'], $token ) ) {
					return self::error( 'openseo_conflict_stale_revision', 'Draft state changed since approval. Refresh and re-approve.', 409 );
				}

				$validated_refs = self::validate_references( (string) $post->post_type, $input );
				if ( $validated_refs instanceof \WP_Error ) {
					return $validated_refs;
				}

				$new_content = null;
				if ( isset( $input['content'] ) && is_string( $input['content'] ) ) {
					$new_content = self::sanitize_content( $input['content'] );
				} elseif ( isset( $input['targeted_replacements'] ) && is_array( $input['targeted_replacements'] ) ) {
					$working = (string) $post->post_content;
					foreach ( $input['targeted_replacements'] as $replacement ) {
						if ( ! is_array( $replacement ) || ! isset( $replacement['find'], $replacement['replace'] )
							|| ! is_string( $replacement['find'] ) || ! is_string( $replacement['replace'] ) || '' === $replacement['find'] ) {
							return self::error( 'openseo_invalid_input', 'Provide valid targeted_replacements.', 400 );
						}
						$count = substr_count( $working, $replacement['find'] );
						if ( 1 !== $count ) {
							return self::error( 'openseo_ambiguous_target', 'Targeted replacement must match exactly once in the draft content.', 409 );
						}
						$working = str_replace( $replacement['find'], $replacement['replace'], $working );
					}
					$new_content = self::sanitize_content( $working );
				}

				$claim = Receipt_Store::claim( $key, get_current_user_id(), 'openseo/update-draft-content', $post_id, $payload_hash, (string) $before['concurrency_token'] );
				if ( $claim instanceof \WP_Error ) {
					return $claim;
				}
				if ( 'replay' === $claim['state'] ) {
					return array( 'replayed' => true, 'receipt' => $claim['receipt'] ) + ( is_array( $claim['receipt']['receipt'] ?? null ) ? $claim['receipt']['receipt'] : array() );
				}

				$postarr = array(
					'ID'          => $post_id,
					'post_status' => 'draft', // Never allow status promotion.
				);
				if ( isset( $input['title'] ) && is_string( $input['title'] ) ) {
					$postarr['post_title'] = sanitize_text_field( trim( $input['title'] ) );
				}
				if ( null !== $new_content ) {
					$postarr['post_content'] = $new_content;
				}
				if ( isset( $input['excerpt'] ) && is_string( $input['excerpt'] ) ) {
					$postarr['post_excerpt'] = sanitize_textarea_field( $input['excerpt'] );
				}
				if ( isset( $input['slug'] ) && is_string( $input['slug'] ) ) {
					$postarr['post_name'] = sanitize_title( $input['slug'] );
				}
				if ( isset( $validated_refs['category_ids'] ) ) {
					$postarr['post_category'] = $validated_refs['category_ids'];
				}

				$updated = wp_update_post( wp_slash( $postarr ), true );
				if ( $updated instanceof \WP_Error || (int) $updated <= 0 ) {
					return self::error( $updated instanceof \WP_Error ? $updated->get_error_code() : 'openseo_update_failed', 'Failed to update draft.', 500 );
				}

				if ( isset( $validated_refs['tag_ids'] ) ) {
					wp_set_post_terms( $post_id, $validated_refs['tag_ids'], 'post_tag', false );
				}
				if ( array_key_exists( 'featured_media_id', $input ) ) {
					if ( null === $input['featured_media_id'] && function_exists( 'delete_post_thumbnail' ) ) {
						delete_post_thumbnail( $post_id );
					} elseif ( isset( $validated_refs['featured_media_id'] ) && function_exists( 'set_post_thumbnail' ) ) {
						set_post_thumbnail( $post_id, $validated_refs['featured_media_id'] );
					}
				}

				Concurrency::flush_post_caches( $post_id );
				$after_post = get_post( $post_id );
				if ( ! $after_post || 'draft' !== $after_post->post_status ) {
					return self::error( 'openseo_post_write_invariant_failed', 'Draft status invariant failed after update; transaction rolled back.', 409 );
				}
				$after = Concurrency::snapshot( $after_post );
				if ( ! empty( $after['builder']['is_elementor_managed'] ) ) {
					return self::error( 'openseo_post_write_invariant_failed', 'Builder ownership invariant failed after update; transaction rolled back.', 409 );
				}
				$response = array(
					'replayed'                 => false,
					'post_id'                  => $post_id,
					'status'                   => (string) $after_post->post_status,
					'before_concurrency_token' => $before['concurrency_token'],
					'after_concurrency_token'  => $after['concurrency_token'],
					'readback_verified'        => true,
					'idempotency_key'          => $key,
				);
				Receipt_Store::complete_success( $key, $post_id, (string) $after['concurrency_token'], $response );
				$response['receipt'] = Receipt_Store::get_by_key_for_actor( $key, get_current_user_id() );
				$defer_post_commit(
					static function () use ( $post_id ): void {
						if ( function_exists( 'do_action' ) ) {
							do_action( 'save_post', $post_id, get_post( $post_id ), true );
						}
					}
				);
				return $response;
			}
		);
	}

	private static function patch_draft_seo_metadata( array $input ): array|\WP_Error {
		$post_id    = (int) ( $input['post_id'] ?? 0 );
		$key        = (string) ( $input['idempotency_key'] ?? '' );
		$token      = (string) ( $input['expected_concurrency_token'] ?? '' );
		$seo_plugin = (string) ( $input['seo_plugin'] ?? '' );
		$patch      = $input['patch'] ?? null;
		if ( ! is_array( $patch ) ) {
			return self::error( 'openseo_invalid_input', 'Provide a valid SEO patch object.', 400 );
		}

		$payload_hash = hash( 'sha256', Concurrency::canonical_json( $input ) );
		$existing     = Receipt_Store::get_by_key_for_actor( $key, get_current_user_id() );
		if ( null !== $existing ) {
			$replay = Receipt_Store::claim( $key, get_current_user_id(), 'openseo/patch-draft-seo-metadata', $post_id, $payload_hash );
			if ( $replay instanceof \WP_Error ) {
				return $replay;
			}
			return array( 'replayed' => true, 'receipt' => $replay['receipt'] ) + ( is_array( $replay['receipt']['receipt'] ?? null ) ? $replay['receipt']['receipt'] : array() );
		}

		return Concurrency::with_atomic_post_transaction(
			$post_id,
			static function ( callable $defer_post_commit ) use ( $post_id, $key, $token, $seo_plugin, $patch, $payload_hash ): array|\WP_Error {
				$post = get_post( $post_id );
				if ( ! $post ) {
					return self::error( 'openseo_not_found', 'Draft was not found.', 404 );
				}
				$access = Permissions::can_edit_draft_seo( $post );
				if ( true !== $access ) {
					return $access;
				}
				$builder_ok = Builder_Inspector::assert_safe_for_draft_mutation( $post, 'seo' );
				if ( true !== $builder_ok ) {
					return $builder_ok;
				}

				$before = Concurrency::snapshot( $post );
				if ( ! hash_equals( (string) $before['concurrency_token'], $token ) ) {
					return self::error( 'openseo_conflict_stale_revision', 'Draft content or SEO metadata changed since approval.', 409 );
				}

				$validated = Seo_Adapter_Manager::validate_patch( $seo_plugin, $patch );
				if ( $validated instanceof \WP_Error ) {
					return $validated;
				}

				$claim = Receipt_Store::claim( $key, get_current_user_id(), 'openseo/patch-draft-seo-metadata', $post_id, $payload_hash, (string) $before['concurrency_token'] );
				if ( $claim instanceof \WP_Error ) {
					return $claim;
				}
				if ( 'replay' === $claim['state'] ) {
					return array( 'replayed' => true, 'receipt' => $claim['receipt'] ) + ( is_array( $claim['receipt']['receipt'] ?? null ) ? $claim['receipt']['receipt'] : array() );
				}

				$result = Seo_Adapter_Manager::patch_post( $post, $seo_plugin, $patch, false );
				if ( $result instanceof \WP_Error ) {
					return $result;
				}
				if ( empty( $result['readback_verified'] ) ) {
					return self::error( 'openseo_readback_mismatch', 'SEO metadata readback did not match the approved patch; transaction rolled back.', 409 );
				}

				Concurrency::flush_post_caches( $post_id );
				$after_post = get_post( $post_id );
				if ( ! $after_post || 'draft' !== $after_post->post_status ) {
					return self::error( 'openseo_post_write_invariant_failed', 'Draft status invariant failed after SEO patch; transaction rolled back.', 409 );
				}
				$after = Concurrency::snapshot( $after_post );
				if ( ! empty( $after['builder']['is_elementor_managed'] ) ) {
					return self::error( 'openseo_post_write_invariant_failed', 'Builder ownership invariant failed after SEO patch; transaction rolled back.', 409 );
				}
				$response = array(
					'replayed'                 => false,
					'post_id'                  => $post_id,
					'status'                   => (string) $after_post->post_status,
					'before_concurrency_token' => $before['concurrency_token'],
					'after_concurrency_token'  => $after['concurrency_token'],
					'idempotency_key'          => $key,
				) + $result;
				Receipt_Store::complete_success( $key, $post_id, (string) $after['concurrency_token'], $response );
				$response['receipt'] = Receipt_Store::get_by_key_for_actor( $key, get_current_user_id() );
				$defer_post_commit(
					static function () use ( $post_id ): void {
						if ( function_exists( 'do_action' ) ) {
							do_action( 'save_post', $post_id, get_post( $post_id ), true );
						}
					}
				);
				return $response;
			}
		);
	}

	private static function apply_draft_internal_links( array $input ): array|\WP_Error {
		$post_id = (int) ( $input['post_id'] ?? 0 );
		$key     = (string) ( $input['idempotency_key'] ?? '' );
		$token   = (string) ( $input['expected_concurrency_token'] ?? '' );
		$ops     = $input['operations'] ?? null;
		if ( ! is_array( $ops ) || empty( $ops ) || count( $ops ) > self::MAX_LINK_OPS ) {
			return self::error( 'openseo_invalid_input', 'Provide 1 to 20 internal link operations.', 400 );
		}

		$payload_hash = hash( 'sha256', Concurrency::canonical_json( $input ) );
		$existing     = Receipt_Store::get_by_key_for_actor( $key, get_current_user_id() );
		if ( null !== $existing ) {
			$replay = Receipt_Store::claim( $key, get_current_user_id(), 'openseo/apply-draft-internal-links', $post_id, $payload_hash );
			if ( $replay instanceof \WP_Error ) {
				return $replay;
			}
			return array( 'replayed' => true, 'receipt' => $replay['receipt'] ) + ( is_array( $replay['receipt']['receipt'] ?? null ) ? $replay['receipt']['receipt'] : array() );
		}

		return Concurrency::with_atomic_post_transaction(
			$post_id,
			static function ( callable $defer_post_commit ) use ( $post_id, $key, $token, $ops, $payload_hash ): array|\WP_Error {
				$post = get_post( $post_id );
				if ( ! $post ) {
					return self::error( 'openseo_not_found', 'Draft was not found.', 404 );
				}
				$access = Permissions::can_edit_draft( $post );
				if ( true !== $access ) {
					return $access;
				}
				$builder_ok = Builder_Inspector::assert_safe_for_draft_mutation( $post, 'links' );
				if ( true !== $builder_ok ) {
					return $builder_ok;
				}

				$before = Concurrency::snapshot( $post );
				if ( ! hash_equals( (string) $before['concurrency_token'], $token ) ) {
					return self::error( 'openseo_conflict_stale_revision', 'Draft changed since approval. Refresh and re-approve.', 409 );
				}

				$home    = (string) home_url( '/' );
				$working = (string) $post->post_content;
				$applied = array();

				foreach ( $ops as $op ) {
					if ( ! is_array( $op ) || ! isset( $op['op'], $op['anchor_text'] ) || ! is_string( $op['anchor_text'] ) || '' === trim( $op['anchor_text'] ) ) {
						return self::error( 'openseo_invalid_input', 'Each link operation requires op and non-empty anchor_text.', 400 );
					}
					$anchor = $op['anchor_text'];
					$kind   = $op['op'];

					if ( 'add_link' === $kind ) {
						$url = self::validate_internal_url( (string) ( $op['target_url'] ?? '' ), $home );
						if ( $url instanceof \WP_Error ) {
							return $url;
						}
						$rel_attr = self::safe_rel_attr( $op['rel'] ?? '' );
						$tag      = '<a href="' . esc_url( $url ) . '"' . $rel_attr . '>' . esc_html( $anchor ) . '</a>';
						$updated  = self::replace_plain_text_once( $working, $anchor, $tag );
						if ( $updated instanceof \WP_Error ) {
							return $updated;
						}
						$working   = $updated;
						$applied[] = array( 'op' => $kind, 'anchor_text' => $anchor, 'target_url' => $url );
					} elseif ( 'update_link' === $kind ) {
						$current_url = self::validate_internal_url( (string) ( $op['current_url'] ?? '' ), $home );
						$target_url  = self::validate_internal_url( (string) ( $op['target_url'] ?? '' ), $home );
						if ( $current_url instanceof \WP_Error ) {
							return $current_url;
						}
						if ( $target_url instanceof \WP_Error ) {
							return $target_url;
						}
						$pattern = '~(<a\b[^>]*href=["\'])' . preg_quote( $current_url, '~' ) . '(["\'][^>]*>)(' . preg_quote( $anchor, '~' ) . ')(</a>)~iu';
						$count   = preg_match_all( $pattern, $working );
						if ( 1 !== $count ) {
							return self::error( 'openseo_ambiguous_target', 'Target internal link was not matched uniquely.', 409 );
						}
						$working   = (string) preg_replace( $pattern, '$1' . esc_url( $target_url ) . '$2$3$4', $working, 1 );
						$applied[] = array( 'op' => $kind, 'anchor_text' => $anchor, 'current_url' => $current_url, 'target_url' => $target_url );
					} elseif ( 'remove_link' === $kind ) {
						$current_url = self::validate_internal_url( (string) ( $op['current_url'] ?? '' ), $home );
						if ( $current_url instanceof \WP_Error ) {
							return $current_url;
						}
						$pattern = '~<a\b[^>]*href=["\']' . preg_quote( $current_url, '~' ) . '["\'][^>]*>(' . preg_quote( $anchor, '~' ) . ')</a>~iu';
						$count   = preg_match_all( $pattern, $working );
						if ( 1 !== $count ) {
							return self::error( 'openseo_ambiguous_target', 'Internal link to remove was not matched uniquely.', 409 );
						}
						$working   = (string) preg_replace( $pattern, '$1', $working, 1 );
						$applied[] = array( 'op' => $kind, 'anchor_text' => $anchor, 'current_url' => $current_url );
					} else {
						return self::error( 'openseo_invalid_input', 'Unsupported link operation.', 400 );
					}
				}

				$claim = Receipt_Store::claim( $key, get_current_user_id(), 'openseo/apply-draft-internal-links', $post_id, $payload_hash, (string) $before['concurrency_token'] );
				if ( $claim instanceof \WP_Error ) {
					return $claim;
				}
				if ( 'replay' === $claim['state'] ) {
					return array( 'replayed' => true, 'receipt' => $claim['receipt'] ) + ( is_array( $claim['receipt']['receipt'] ?? null ) ? $claim['receipt']['receipt'] : array() );
				}

				$updated = wp_update_post(
					wp_slash(
						array(
							'ID'           => $post_id,
							'post_status'  => 'draft',
							'post_content' => self::sanitize_content( $working ),
						)
					),
					true
				);
				if ( $updated instanceof \WP_Error || (int) $updated <= 0 ) {
					return self::error( $updated instanceof \WP_Error ? $updated->get_error_code() : 'openseo_update_failed', 'Failed to apply internal links.', 500 );
				}

				Concurrency::flush_post_caches( $post_id );
				$after_post = get_post( $post_id );
				if ( ! $after_post || 'draft' !== $after_post->post_status ) {
					return self::error( 'openseo_post_write_invariant_failed', 'Draft status invariant failed after link update; transaction rolled back.', 409 );
				}
				$after = Concurrency::snapshot( $after_post );
				if ( ! empty( $after['builder']['is_elementor_managed'] ) ) {
					return self::error( 'openseo_post_write_invariant_failed', 'Builder ownership invariant failed after link update; transaction rolled back.', 409 );
				}
				$inspection = Link_Inspector::inspect_post_links( $after_post, 100 );
				$response   = array(
					'replayed'                 => false,
					'post_id'                  => $post_id,
					'status'                   => (string) $after_post->post_status,
					'applied_operations'       => $applied,
					'before_concurrency_token' => $before['concurrency_token'],
					'after_concurrency_token'  => $after['concurrency_token'],
					'link_inspection'          => $inspection,
					'readback_verified'        => true,
					'idempotency_key'          => $key,
				);
				Receipt_Store::complete_success( $key, $post_id, (string) $after['concurrency_token'], $response );
				$response['receipt'] = Receipt_Store::get_by_key_for_actor( $key, get_current_user_id() );
				$defer_post_commit(
					static function () use ( $post_id ): void {
						if ( function_exists( 'do_action' ) ) {
							do_action( 'save_post', $post_id, get_post( $post_id ), true );
						}
					}
				);
				return $response;
			}
		);
	}

	private static function get_mutation_receipt( array $input ): array {
		$key     = (string) ( $input['idempotency_key'] ?? '' );
		$receipt = Receipt_Store::get_by_key_for_actor( $key, get_current_user_id() );
		return array(
			'found'   => null !== $receipt,
			'receipt' => $receipt,
		);
	}

	private static function list_mutation_receipts( array $input ): array {
		$page     = max( 1, (int) ( $input['page'] ?? 1 ) );
		$per_page = min( max( 1, (int) ( $input['per_page'] ?? 20 ) ), 50 );
		return array(
			'page'     => $page,
			'per_page' => $per_page,
			'items'    => Receipt_Store::list_for_actor( get_current_user_id(), $page, $per_page ),
		);
	}

	/** @return array<string, mixed>|\WP_Error */
	private static function validate_references( string $post_type, array $input ): array|\WP_Error {
		$out = array();
		foreach ( array( 'category_ids' => 'category', 'tag_ids' => 'post_tag' ) as $arg => $taxonomy ) {
			if ( ! isset( $input[ $arg ] ) ) {
				continue;
			}
			if ( 'post' !== $post_type ) {
				return self::error( 'openseo_invalid_input', 'Categories and tags apply only to posts.', 400 );
			}
			$ids = array();
			foreach ( (array) $input[ $arg ] as $term_id ) {
				$tid = (int) $term_id;
				if ( $tid < 1 || ( function_exists( 'term_exists' ) && ! term_exists( $tid, $taxonomy ) ) ) {
					return self::error( 'openseo_invalid_input', sprintf( 'Invalid %s term ID: %d.', $taxonomy, $tid ), 400 );
				}
				$ids[] = $tid;
			}
			$out[ $arg ] = array_values( array_unique( $ids ) );
		}

		if ( isset( $input['parent_id'] ) ) {
			if ( 'page' !== $post_type ) {
				return self::error( 'openseo_invalid_input', 'parent_id applies only to pages.', 400 );
			}
			$parent = get_post( (int) $input['parent_id'] );
			if ( ! $parent || 'page' !== $parent->post_type || true !== Permissions::can_read_post( $parent ) ) {
				return self::error( 'openseo_forbidden', 'Referenced parent page is unavailable or outside scope.', 403 );
			}
			$out['parent_id'] = (int) $parent->ID;
		}

		if ( isset( $input['featured_media_id'] ) && null !== $input['featured_media_id'] ) {
			$media = get_post( (int) $input['featured_media_id'] );
			if ( ! $media || true !== Permissions::can_read_media( $media ) ) {
				return self::error( 'openseo_forbidden', 'Referenced featured media is unavailable or outside scope.', 403 );
			}
			$out['featured_media_id'] = (int) $media->ID;
		}

		return $out;
	}

	private static function validate_internal_url( string $url, string $home ): string|\WP_Error {
		$trimmed = trim( $url );
		if ( '' === $trimmed || 1 === preg_match( '~[\x00-\x20\\\\]~', $trimmed )
			|| 1 === preg_match( '~\A(?:javascript|data|vbscript)\s*:~i', $trimmed ) ) {
			return self::error( 'openseo_invalid_input', 'Invalid or unsafe link URL.', 400 );
		}
		$parts = parse_url( $trimmed );
		$base  = parse_url( $home );
		if ( ! is_array( $parts ) || ! is_array( $base ) || isset( $parts['user'] ) || isset( $parts['pass'] )
			|| ! in_array( strtolower( $parts['scheme'] ?? '' ), array( 'http', 'https' ), true ) ) {
			return self::error( 'openseo_invalid_input', 'Internal links must be valid HTTP(S) URLs without credentials.', 400 );
		}
		$scheme      = strtolower( $parts['scheme'] );
		$base_scheme = strtolower( $base['scheme'] ?? $scheme );
		$host        = strtolower( $parts['host'] ?? '' );
		$base_host   = strtolower( $base['host'] ?? '' );
		$port        = $parts['port'] ?? ( 'https' === $scheme ? 443 : 80 );
		$base_port   = $base['port'] ?? ( 'https' === $base_scheme ? 443 : 80 );
		$root        = rtrim( $base['path'] ?? '', '/' );
		$path        = $parts['path'] ?? '/';
		if ( $host !== $base_host || $port !== $base_port || ( '' !== $root && $root !== $path && ! str_starts_with( $path, $root . '/' ) ) ) {
			return self::error( 'openseo_invalid_input', 'Link target must belong to the same WordPress site origin.', 400 );
		}
		return $trimmed;
	}

	private static function safe_rel_attr( mixed $rel ): string {
		if ( ! is_string( $rel ) || '' === trim( $rel ) ) {
			return '';
		}
		$allowed = array( 'nofollow', 'sponsored', 'ugc', 'noopener', 'noreferrer' );
		$tokens  = array();
		foreach ( preg_split( '~\s+~', strtolower( trim( $rel ) ) ) ?: array() as $token ) {
			if ( in_array( $token, $allowed, true ) ) {
				$tokens[] = $token;
			}
		}
		return empty( $tokens ) ? '' : ' rel="' . implode( ' ', array_unique( $tokens ) ) . '"';
	}

	private static function replace_plain_text_once( string $html, string $needle, string $replacement ): string|\WP_Error {
		// Split into HTML tags/comments vs text segments so we never inject inside block comments or existing <a> tags.
		$parts   = preg_split( '~(<!--.*?-->|<[^>]+>)~s', $html, -1, PREG_SPLIT_DELIM_CAPTURE );
		if ( ! is_array( $parts ) ) {
			return self::error( 'openseo_invalid_input', 'Could not parse draft content safely.', 400 );
		}
		$in_anchor   = 0;
		$matches     = 0;
		$target_idx  = -1;
		$target_pos  = -1;
		foreach ( $parts as $idx => $part ) {
			if ( str_starts_with( $part, '<!--' ) ) {
				continue;
			}
			if ( str_starts_with( $part, '<' ) ) {
				if ( 1 === preg_match( '~^<a\b~i', $part ) ) {
					++$in_anchor;
				} elseif ( 1 === preg_match( '~^</a\s*>~i', $part ) && $in_anchor > 0 ) {
					--$in_anchor;
				}
				continue;
			}
			if ( $in_anchor > 0 ) {
				continue;
			}
			$count = substr_count( $part, $needle );
			if ( $count > 0 ) {
				$matches   += $count;
				$target_idx = $idx;
				$target_pos = strpos( $part, $needle );
			}
		}
		if ( 1 !== $matches || $target_idx < 0 || false === $target_pos || $target_pos < 0 ) {
			return self::error( 'openseo_ambiguous_target', 'Anchor text must appear exactly once in plain text outside links and comments.', 409 );
		}
		$segment              = $parts[ $target_idx ];
		$parts[ $target_idx ] = substr_replace( $segment, $replacement, $target_pos, strlen( $needle ) );
		return implode( '', $parts );
	}

	private static function sanitize_content( string $content ): string {
		// Preserve Gutenberg block comments cleanly while sanitizing HTML via WordPress KSES when available.
		if ( ! function_exists( 'wp_kses_post' ) ) {
			return $content;
		}
		$parts = preg_split( '~(<!--\s*/?wp:.*?-->)~s', $content, -1, PREG_SPLIT_DELIM_CAPTURE );
		if ( ! is_array( $parts ) ) {
			return wp_kses_post( $content );
		}
		foreach ( $parts as $idx => $part ) {
			if ( 1 === preg_match( '~\A<!--\s*/?wp:.*-->\z~s', $part ) ) {
				continue;
			}
			$parts[ $idx ] = wp_kses_post( $part );
		}
		return implode( '', $parts );
	}

	private static function error( string $code, string $message, int $status ): \WP_Error {
		return new \WP_Error( $code, $message, array( 'status' => $status ) );
	}
}
