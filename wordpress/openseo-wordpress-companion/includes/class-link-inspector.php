<?php

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Link_Inspector {
	private const MAX_HTML_BYTES = 524288;

	public static function inspect_post_links( object $post, int $limit = 100 ): array {
		$limit = min( max( $limit, 1 ), 200 );
		$raw   = (string) ( $post->post_content ?? '' );
		$html  = Stored_Content::prefix( $raw, self::MAX_HTML_BYTES );
		$home  = (string) home_url( '/' );
		$base  = (string) get_permalink( $post ) ?: $home;
		$links = $resolved = array();
		$total = $internal = $external = $suspicious = 0;

		foreach ( self::anchors( $html ) as $anchor ) {
			++$total;
			if ( count( $links ) >= $limit ) {
				continue;
			}

			$link = self::classify( $anchor, $base, $home );
			$internal   += (int) ( 'internal' === $link['kind'] );
			$external   += (int) ( 'external' === $link['kind'] );
			$suspicious += (int) $link['is_suspicious'];

			if ( 'internal' === $link['kind'] && function_exists( 'url_to_postid' ) ) {
				$url = explode( '#', $link['normalized_url'], 2 )[0];
				if ( ! isset( $resolved[ $url ] ) ) {
					$id     = (int) url_to_postid( $url );
					$target = $id > 0 ? get_post( $id ) : null;
					$result = array( null, 'unresolved_or_not_found' );
					if ( $target ) {
						$result = true === Permissions::can_read_post( $target )
							? array( $id, 'resolved_readable' )
							: array( null, 'outside_read_scope' );
					}
					$resolved[ $url ] = $result;
				}
				list( $link['target_post_id'], $link['target_status'] ) = $resolved[ $url ];
			}
			$links[] = $link;
		}

		return array(
			'post_id'          => (int) $post->ID,
			'contract_version' => OPENSEO_WP_COMPANION_CONTRACT_VERSION,
			'total_found'      => $total,
			'truncated'        => $total > $limit || $html !== $raw,
			'internal_count'   => $internal,
			'external_count'   => $external,
			'suspicious_count' => $suspicious,
			'links'            => $links,
			'untrusted_fields' => array( 'links[].href', 'links[].normalized_url', 'links[].anchor_text', 'links[].rel' ),
		);
	}

	private static function anchors( string $html ): iterable {
		if ( class_exists( '\DOMDocument' ) ) {
			$document = new \DOMDocument( '1.0', 'UTF-8' );
			$previous = libxml_use_internal_errors( true );
			try {
				// Encode literal controls as references so the HTML parser cannot discard them from href.
				$html = preg_replace_callback( '~[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]~', static fn( array $match ): string => sprintf( '&amp;#%d;', ord( $match[0] ) ), $html ) ?? $html;
				$loaded = $document->loadHTML( '<?xml encoding="UTF-8"?>' . $html, LIBXML_NONET );
			} finally {
				libxml_clear_errors();
				libxml_use_internal_errors( $previous );
			}
			if ( $loaded ) {
				foreach ( $document->getElementsByTagName( 'a' ) as $node ) {
					if ( $node->hasAttribute( 'href' ) ) {
						yield array( $node->getAttribute( 'href' ), trim( $node->textContent ), $node->getAttribute( 'rel' ) );
					}
				}
				return;
			}
		}

		// Tokenize a bounded HTML prefix on PHP installations without DOM.
		// Consume comments and raw-text elements before looking at anchor tags.
		$tokens = <<<'REGEX'
~<!--.*?(?:-->|$)|<(script|style|textarea|title|xmp|iframe|noembed|noframes|template)\b(?:"[^"]*"|'[^']*'|[^'">])*+>.*?(?:</\1\s*>|$)|</?([a-z][a-z0-9:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'">])*+)>~is
REGEX;
		$attributes = <<<'REGEX'
~([^\s/=<>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?~
REGEX;
		preg_match_all( $tokens, $html, $tags, PREG_SET_ORDER | PREG_OFFSET_CAPTURE );
		$anchor = null;
		foreach ( $tags as $tag ) {
			if ( 'a' !== strtolower( $tag[2][0] ?? '' ) ) {
				continue;
			}
			list( $markup, $offset ) = $tag[0];
			if ( null !== $anchor ) {
				yield array( $anchor[0], Stored_Content::plain_text( substr( $html, $anchor[2], $offset - $anchor[2] ) ), $anchor[1] );
				$anchor = null;
			}
			if ( str_starts_with( $markup, '</' ) ) {
				continue;
			}

			preg_match_all( $attributes, $tag[3][0], $matches, PREG_SET_ORDER | PREG_UNMATCHED_AS_NULL );
			$values = array();
			foreach ( $matches as $match ) {
				$key = strtolower( $match[1] );
				$values[ $key ] ??= html_entity_decode( $match[2] ?? $match[3] ?? $match[4] ?? '', ENT_QUOTES | ENT_HTML5, 'UTF-8' );
			}
			if ( isset( $values['href'] ) ) {
				$anchor = array( $values['href'], $values['rel'] ?? '', $offset + strlen( $markup ) );
			}
		}
		if ( null !== $anchor ) {
			yield array( $anchor[0], Stored_Content::plain_text( substr( $html, $anchor[2] ) ), $anchor[1] );
		}
	}

	private static function classify( array $anchor, string $base, string $home ): array {
		list( $href, $text, $rel ) = $anchor;
		$value = trim( $href );
		$kind  = 'invalid';
		$url   = null;
		// Some HTML parsers preserve numeric control references instead of decoding them.
		$control = preg_match( '~[\x00-\x1f\x7f]|&#(?:0*(?:[0-9]|[12][0-9]|3[01]|127)(?![0-9])|x0*(?:[0-9a-f]|1[0-9a-f]|7f)(?![a-f0-9]));?~i', $href );
		$reference = parse_url( $value );
		if ( $control || preg_match( '~\A(?:javascript|data|vbscript)\s*:~i', $value )
			|| preg_match( '~\A(?:[a-z][a-z0-9+.-]*:)?//[^/?#]*@~i', $value ) ) {
			$kind = 'suspicious';
		} elseif ( '' !== $value && false !== $reference && ! preg_match( '~[\x00-\x20\\\\]~', $value ) ) {
			$scheme = strtolower( $reference['scheme'] ?? '' );
			if ( str_starts_with( $value, '#' ) ) {
				$kind = 'anchor';
				$url  = $value;
			} elseif ( in_array( $scheme, array( 'mailto', 'tel' ), true ) && ! empty( $reference['path'] ) ) {
				$kind = $scheme;
				$url  = $scheme . substr( $value, strlen( $scheme ) );
			} elseif ( in_array( $scheme, array( '', 'http', 'https' ), true ) ) {
				$url = self::absolute_url( $reference, $base );
				if ( null !== $url ) {
					$kind = self::is_internal( $url, $home ) ? 'internal' : 'external';
				}
			}
		}

		return array(
			'href'            => $href,
			'normalized_url'  => $url,
			'anchor_text'     => $text,
			'rel'             => $rel,
			'kind'            => $kind,
			'is_suspicious'   => 'suspicious' === $kind,
			'target_post_id'  => null,
			'target_status'   => 'not_checked',
		);
	}

	private static function absolute_url( array $reference, string $base ): ?string {
		$base_parts = parse_url( $base );
		if ( ! is_array( $base_parts ) || ( isset( $reference['scheme'] ) && ! isset( $reference['host'] ) ) ) {
			return null;
		}
		$origin = isset( $reference['host'] ) ? $reference : $base_parts;
		$scheme = strtolower( $origin['scheme'] ?? $base_parts['scheme'] ?? '' );
		$host   = strtolower( $origin['host'] ?? '' );
		if ( ! in_array( $scheme, array( 'http', 'https' ), true ) || ! preg_match( '~\A(?:[a-z0-9_.-]+|\[[a-f0-9:.]+\])\z~i', $host ) ) {
			return null;
		}

		$path = $reference['path'] ?? '';
		if ( ! isset( $reference['host'] ) && ! str_starts_with( $path, '/' ) ) {
			$base_path = $base_parts['path'] ?? '/';
			$path = '' === $path ? $base_path : substr( $base_path, 0, strrpos( $base_path, '/' ) + 1 ) . $path;
		}
		$path = '' === $path ? '/' : $path;
		$parts = explode( '/', substr( $path, 1 ) );
		$last  = count( $parts ) - 1;
		$segments = array();
		foreach ( $parts as $index => $segment ) {
			$dots = strtolower( $segment );
			$dots = str_replace( '%2e', '.', $dots );
			if ( '..' === $dots ) {
				array_pop( $segments );
			} elseif ( '.' !== $dots ) {
				$segments[] = $segment;
			}
			if ( $index === $last && ( '.' === $dots || '..' === $dots ) ) {
				$segments[] = '';
			}
		}
		$path = '/' . implode( '/', $segments );
		$query = isset( $reference['query'] ) ? '?' . $reference['query'] : '';
		$fragment = isset( $reference['fragment'] ) ? '#' . $reference['fragment'] : '';

		return $scheme . '://' . $host . ( isset( $origin['port'] ) ? ':' . $origin['port'] : '' ) . $path . $query . $fragment;
	}

	private static function is_internal( string $url, string $home ): bool {
		$target = parse_url( $url );
		$site   = parse_url( $home );
		$path   = $target['path'] ?? '/';
		$root   = rtrim( $site['path'] ?? '', '/' );
		$host   = $target['host'] ?? '';
		$port   = $target['port'] ?? ( 'https' === $target['scheme'] ? 443 : 80 );

		if ( $host !== strtolower( $site['host'] ?? '' )
			|| $port !== ( $site['port'] ?? ( 'https' === $target['scheme'] ? 443 : 80 ) )
			|| ( $root !== $path && ! str_starts_with( $path, $root . '/' ) ) ) {
			return false;
		}
		if ( is_multisite() && function_exists( 'get_site_by_path' ) ) {
			$target_site = get_site_by_path( $host, $path );
			return $target_site && (int) $target_site->blog_id === get_current_blog_id();
		}

		return true;
	}
}
