<?php

declare( strict_types=1 );

namespace OpenSEO\WordPressCompanion;

defined( 'ABSPATH' ) || exit;

final class Stored_Content {
	public static function prefix( string $text, int $bytes ): string {
		if ( strlen( $text ) <= $bytes ) {
			return $text;
		}

		// Back up to the beginning of a UTF-8 character if the cut splits one.
		while ( $bytes > 0 && ( ord( $text[ $bytes ] ) & 0xc0 ) === 0x80 ) {
			--$bytes;
		}

		return substr( $text, 0, $bytes );
	}

	public static function plain_text( string $html ): string {
		return trim( html_entity_decode( wp_strip_all_tags( $html ), ENT_QUOTES | ENT_HTML5, 'UTF-8' ) );
	}
}
