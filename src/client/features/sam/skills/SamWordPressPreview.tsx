import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { inspectWordPressReadPreviewFn } from "@/serverFunctions/samCapabilities";
import type {
  WordPressConnectionRef,
  WordPressReadInspectInput,
} from "@/shared/samExternalMcp";

type Preview = WordPressReadInspectInput["preview"];
const previewLabels = {
  list_content: "List posts",
  get_content: "Read post",
  get_seo_metadata: "Inspect SEO metadata",
  inspect_internal_links: "Inspect internal links",
  inspect_builder: "Inspect builder",
} satisfies Record<Preview["ability"], string>;

export function SamWordPressPreview({
  refInput,
  grantedSlugs,
}: {
  refInput: WordPressConnectionRef;
  grantedSlugs: string[];
}) {
  const [ability, setAbility] = useState<string>("list_content");
  const [postId, setPostId] = useState("");
  const preview = useMutation({
    mutationFn: (request: Preview) =>
      inspectWordPressReadPreviewFn({
        data: { ...refInput, preview: request },
      }),
  });
  const allowed = grantedSlugs.includes(
    `openseo/${ability.replaceAll("_", "-")}`,
  );
  const validId =
    /^[1-9]\d*$/.test(postId) && Number.isSafeInteger(Number(postId));

  return (
    <details className="rounded border border-base-300 p-2">
      <summary className="cursor-pointer font-medium">
        Read-only inspection preview
      </summary>
      <form
        className="mt-2 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!allowed || preview.isPending) return;
          if (ability === "list_content") {
            preview.mutate({
              ability,
              args: { post_type: "post", per_page: 5 },
            });
          } else if (
            validId &&
            (ability === "get_content" ||
              ability === "get_seo_metadata" ||
              ability === "inspect_internal_links" ||
              ability === "inspect_builder")
          ) {
            preview.mutate({ ability, args: { post_id: Number(postId) } });
          }
        }}
      >
        <label className="flex flex-col gap-1">
          Read ability
          <select
            value={ability}
            className="select select-bordered select-sm"
            onChange={(event) => {
              preview.reset();
              setAbility(event.target.value);
            }}
          >
            {Object.entries(previewLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {ability !== "list_content" ? (
          <label className="flex flex-col gap-1">
            Post ID
            <input
              dir="ltr"
              inputMode="numeric"
              className="input input-bordered input-sm"
              value={postId}
              onChange={(event) => setPostId(event.target.value)}
            />
          </label>
        ) : null}
        <button
          type="submit"
          className="btn btn-outline btn-sm"
          disabled={
            !allowed ||
            (ability !== "list_content" && !validId) ||
            preview.isPending
          }
        >
          {preview.isPending ? "Reading…" : "Run preview"}
        </button>
      </form>
      {!allowed ? (
        <p className="mt-2">Grant this ability in Tools to run the preview.</p>
      ) : null}
      {preview.data?.ok === false ? (
        <p role="alert" className="mt-2 text-error">
          {preview.data.error}
        </p>
      ) : null}
      {preview.isError ? (
        <p role="alert" className="mt-2 text-error">
          Could not load the preview.
        </p>
      ) : null}
      {preview.data?.ok ? (
        <div className="mt-2 space-y-2">
          <p role="status">{preview.data.notice}</p>
          <div className="max-h-80 overflow-auto rounded border border-base-300 p-2">
            <PreviewValue value={preview.data.data} />
          </div>
        </div>
      ) : null}
    </details>
  );
}

function PreviewValue({
  value,
  field = "",
}: {
  value: unknown;
  field?: string;
}) {
  if (Array.isArray(value)) {
    const entries: unknown[] = value;
    return entries.length ? (
      <ol className="list-decimal space-y-1 ps-5">
        {entries.map((entry, index) => (
          <li key={index}>
            <PreviewValue value={entry} field={field} />
          </li>
        ))}
      </ol>
    ) : (
      <span>None</span>
    );
  }
  if (value && typeof value === "object") {
    const entries: [string, unknown][] = Object.entries(value);
    return (
      <dl className="space-y-1 border-s border-base-300 ps-2">
        {entries.map(([key, entry]) => (
          <div key={key}>
            <dt className="font-medium">{key.replaceAll("_", " ")}</dt>
            <dd>
              <PreviewValue value={entry} field={key} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  const text =
    typeof value === "string"
      ? value
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : "—";
  return (
    <div
      dir={
        /url|href|canonical|og_image/.test(field) || /^https?:\/\//i.test(text)
          ? "ltr"
          : "auto"
      }
      className="whitespace-pre-wrap break-words"
    >
      {text || "—"}
    </div>
  );
}
