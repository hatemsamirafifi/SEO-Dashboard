import { z } from "zod";

export const wordPressPermalinkModeSchema = z.enum(["pretty", "plain"]);
export type WordPressPermalinkMode = z.infer<
  typeof wordPressPermalinkModeSchema
>;

export const wordPressServerChannelSchema = z.enum(["read", "write"]);
export type WordPressServerChannel = z.infer<
  typeof wordPressServerChannelSchema
>;

export const OPENSEO_WP_PRETTY_MCP_PATH = "/wp-json/openseo-mcp/v1/mcp";
export const OPENSEO_WP_PLAIN_MCP_ROUTE = "/?rest_route=/openseo-mcp/v1/mcp";
export const OPENSEO_WP_PRETTY_WRITE_PATH = "/wp-json/openseo-mcp/v1/write";
export const OPENSEO_WP_PLAIN_WRITE_ROUTE =
  "/?rest_route=/openseo-mcp/v1/write";

export function buildWordPressMcpEndpointUrl(
  siteUrl: string,
  permalinkMode: WordPressPermalinkMode,
  channel: WordPressServerChannel = "read",
):
  | { ok: true; endpointUrl: string; siteUrl: string }
  | { ok: false; error: string } {
  // Inspect the raw URL before WHATWG parsing can remove or normalize characters.
  const invalid = {
    ok: false,
    error:
      "Enter an HTTPS WordPress site URL without credentials, a query, or a fragment.",
  } as const;
  if (
    // oxlint-disable-next-line eslint/no-control-regex -- raw or escaped control characters are invalid in a site URL
    /[\u0000-\u0020\u007f-\u009f\\?#]|%(?:0[0-9a-f]|1[0-9a-f]|23|25|2f|3f|5c|7f)/i.test(
      siteUrl,
    ) ||
    !/^https:\/\/[^/@%?#]+(?:\/|$)/i.test(siteUrl)
  )
    return invalid;

  const url = URL.parse(siteUrl);
  if (!url || url.protocol !== "https:" || url.username || url.password)
    return invalid;
  const normalized = url.origin + url.pathname.replace(/\/+$/, "");
  const suffix =
    channel === "write"
      ? permalinkMode === "pretty"
        ? OPENSEO_WP_PRETTY_WRITE_PATH
        : OPENSEO_WP_PLAIN_WRITE_ROUTE
      : permalinkMode === "pretty"
        ? OPENSEO_WP_PRETTY_MCP_PATH
        : OPENSEO_WP_PLAIN_MCP_ROUTE;
  const endpointUrl = normalized + suffix;
  if (endpointUrl.length > 500)
    return { ok: false, error: "The MCP endpoint URL exceeds 500 characters." };
  return { ok: true, siteUrl: normalized, endpointUrl };
}

export function getWordPressEndpointChannel(
  endpointUrl: string,
): { siteUrl: string; channel: WordPressServerChannel } | null {
  for (const [suffix, mode, channel] of [
    [OPENSEO_WP_PRETTY_MCP_PATH, "pretty", "read"],
    [OPENSEO_WP_PLAIN_MCP_ROUTE, "plain", "read"],
    [OPENSEO_WP_PRETTY_WRITE_PATH, "pretty", "write"],
    [OPENSEO_WP_PLAIN_WRITE_ROUTE, "plain", "write"],
  ] as const) {
    if (!endpointUrl.endsWith(suffix)) continue;
    const expected = buildWordPressMcpEndpointUrl(
      endpointUrl.slice(0, -suffix.length),
      mode,
      channel,
    );
    if (expected.ok && expected.endpointUrl === endpointUrl) {
      return { siteUrl: expected.siteUrl, channel };
    }
  }
  return null;
}

export function getWordPressSiteUrlFromEndpoint(
  endpointUrl: string,
): string | null {
  return getWordPressEndpointChannel(endpointUrl)?.siteUrl ?? null;
}

export function isWordPressWriteEndpoint(endpointUrl: string): boolean {
  return getWordPressEndpointChannel(endpointUrl)?.channel === "write";
}
