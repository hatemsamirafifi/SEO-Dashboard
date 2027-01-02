import {
  type buildWordPressMcpEndpointUrl,
  wordPressPermalinkModeSchema,
  wordPressServerChannelSchema,
  type WordPressPermalinkMode,
  type WordPressServerChannel,
} from "@/shared/samWordPressEndpoint";

export function SamWordPressEndpointFields({
  siteUrl,
  siteEndpoint,
  wpChannel,
  permalinkMode,
  onSiteUrlChange,
  onChannelChange,
  onPermalinkChange,
}: {
  siteUrl: string;
  siteEndpoint: ReturnType<typeof buildWordPressMcpEndpointUrl> | null;
  wpChannel: WordPressServerChannel;
  permalinkMode: WordPressPermalinkMode;
  onSiteUrlChange: (url: string) => void;
  onChannelChange: (channel: WordPressServerChannel) => void;
  onPermalinkChange: (mode: WordPressPermalinkMode) => void;
}) {
  return (
    <>
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-medium">WordPress site URL</span>
        <input
          className="input input-sm input-bordered"
          dir="ltr"
          placeholder="https://example.com/blog"
          value={siteUrl}
          aria-invalid={siteEndpoint?.ok === false}
          onChange={(event) => onSiteUrlChange(event.target.value)}
        />
        {siteEndpoint?.ok === false ? (
          <span role="alert" className="text-error">
            {siteEndpoint.error}
          </span>
        ) : null}
      </label>
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-medium">WordPress server channel</span>
        <select
          className="select select-sm select-bordered"
          value={wpChannel}
          onChange={(event) =>
            onChannelChange(
              wordPressServerChannelSchema.parse(event.target.value),
            )
          }
        >
          <option value="read">Read-only (/openseo-mcp/v1/mcp)</option>
          <option value="write">
            Approval-controlled draft writes (/openseo-mcp/v1/write)
          </option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-medium">Permalink mode</span>
        <select
          className="select select-sm select-bordered"
          dir="ltr"
          value={permalinkMode}
          onChange={(event) =>
            onPermalinkChange(
              wordPressPermalinkModeSchema.parse(event.target.value),
            )
          }
        >
          <option value="pretty">
            Pretty{" "}
            {wpChannel === "write"
              ? "/wp-json/openseo-mcp/v1/write"
              : "/wp-json/openseo-mcp/v1/mcp"}
          </option>
          <option value="plain">
            Plain{" "}
            {wpChannel === "write"
              ? "/?rest_route=/openseo-mcp/v1/write"
              : "/?rest_route=/openseo-mcp/v1/mcp"}
          </option>
        </select>
      </label>
    </>
  );
}
