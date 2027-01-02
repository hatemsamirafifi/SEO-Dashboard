import { useMutation } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { proposeWordPressMutationFn } from "@/serverFunctions/samCapabilities";
import type { ExternalMcpScopeInput } from "@/shared/samExternalMcp";
import {
  wpSeoPluginSlugSchema,
  type WordPressProposeMutationInput,
  type WordPressSeoPluginSlug,
} from "@/shared/samWordPressWriteInputs";

const proposalKindSchema = z.enum([
  "create_draft_post",
  "patch_draft_seo_metadata",
  "update_draft_content",
]);
type ProposalKind = z.infer<typeof proposalKindSchema>;

export function SamWordPressProposalForm({
  scope,
  connectionId,
  onCreated,
  onStatusMessage,
}: {
  scope: ExternalMcpScopeInput;
  connectionId: string;
  onCreated: () => void;
  onStatusMessage: (message: string) => void;
}) {
  const [kind, setKind] = useState<ProposalKind>("create_draft_post");
  const [postId, setPostId] = useState("6");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [seoPlugin, setSeoPlugin] =
    useState<WordPressSeoPluginSlug>("wordpress-seo");
  const [seoTitle, setSeoTitle] = useState("");
  const [canonicalUrl, setCanonicalUrl] = useState("");

  const createMutation = useMutation({
    mutationFn: (proposal: WordPressProposeMutationInput) =>
      proposeWordPressMutationFn({
        data: { scope, connectionId, proposal },
      }),
    onSuccess: (res) => {
      if (res.ok) {
        onStatusMessage(
          `Proposal recorded (${res.approval.status}). Review diff before approving.`,
        );
        setTitle("");
        setContent("");
        setSeoTitle("");
        setCanonicalUrl("");
        onCreated();
      } else {
        onStatusMessage(`Proposal blocked: ${res.error}`);
      }
    },
    onError: (error) => {
      onStatusMessage(
        error instanceof Error ? error.message : "Could not record proposal.",
      );
    },
  });

  const validPostId =
    /^[1-9]\d*$/.test(postId.trim()) && Number.isSafeInteger(Number(postId));

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (createMutation.isPending) return;
    if (kind === "create_draft_post") {
      const seoPatch: Record<
        string,
        { action: "set"; value: string } | undefined
      > = {};
      if (seoTitle.trim()) {
        seoPatch.seo_title = { action: "set", value: seoTitle.trim() };
      }
      if (canonicalUrl.trim()) {
        seoPatch.canonical_url = { action: "set", value: canonicalUrl.trim() };
      }
      createMutation.mutate({
        action: "create_draft_post",
        title: title.trim(),
        content,
        ...(Object.keys(seoPatch).length > 0
          ? {
              seo_metadata: {
                seo_plugin: seoPlugin,
                patch: seoPatch,
              },
            }
          : {}),
      });
      return;
    }
    if (!validPostId) return;
    if (kind === "update_draft_content") {
      createMutation.mutate({
        action: "update_draft_content",
        post_id: Number(postId),
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(content.trim() ? { content } : {}),
      });
      return;
    }
    const patch: Record<string, { action: "set"; value: string } | undefined> =
      {};
    if (seoTitle.trim()) {
      patch.seo_title = { action: "set", value: seoTitle.trim() };
    }
    if (canonicalUrl.trim()) {
      patch.canonical_url = { action: "set", value: canonicalUrl.trim() };
    }
    if (Object.keys(patch).length === 0) return;
    createMutation.mutate({
      action: "patch_draft_seo_metadata",
      post_id: Number(postId),
      seo_plugin: seoPlugin,
      patch,
    });
  }

  return (
    <details className="rounded border border-base-300 bg-base-100 p-2">
      <summary className="flex cursor-pointer items-center gap-1 font-medium">
        <Plus className="size-3.5" />
        New draft proposal
      </summary>
      <form className="mt-2 space-y-2" onSubmit={handleSubmit}>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span>Proposal action</span>
            <select
              className="select select-bordered select-xs"
              value={kind}
              onChange={(event) =>
                setKind(proposalKindSchema.parse(event.target.value))
              }
            >
              <option value="create_draft_post">Create draft post</option>
              <option value="update_draft_content">Update draft content</option>
              <option value="patch_draft_seo_metadata">
                Patch draft SEO metadata
              </option>
            </select>
          </label>
          {kind !== "create_draft_post" ? (
            <label className="flex flex-col gap-1">
              <span>Target post ID</span>
              <input
                dir="ltr"
                inputMode="numeric"
                className="input input-bordered input-xs"
                value={postId}
                onChange={(event) => setPostId(event.target.value)}
              />
            </label>
          ) : null}
        </div>
        {kind !== "patch_draft_seo_metadata" ? (
          <>
            <label className="flex flex-col gap-1">
              <span>Draft title</span>
              <input
                dir="auto"
                className="input input-bordered input-xs"
                value={title}
                required={kind === "create_draft_post"}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Draft content</span>
              <textarea
                dir="auto"
                rows={2}
                className="textarea textarea-bordered textarea-xs"
                value={content}
                required={kind === "create_draft_post"}
                onChange={(event) => setContent(event.target.value)}
              />
            </label>
          </>
        ) : null}
        {kind !== "update_draft_content" ? (
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="flex flex-col gap-1">
              <span>SEO plugin</span>
              <select
                className="select select-bordered select-xs"
                value={seoPlugin}
                onChange={(event) =>
                  setSeoPlugin(wpSeoPluginSlugSchema.parse(event.target.value))
                }
              >
                <option value="wordpress-seo">Yoast SEO</option>
                <option value="seo-by-rank-math">Rank Math</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span>SEO title (optional)</span>
              <input
                dir="auto"
                className="input input-bordered input-xs"
                value={seoTitle}
                onChange={(event) => setSeoTitle(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Canonical URL (high impact)</span>
              <input
                dir="ltr"
                className="input input-bordered input-xs"
                placeholder="https://example.com/..."
                value={canonicalUrl}
                onChange={(event) => setCanonicalUrl(event.target.value)}
              />
            </label>
          </div>
        ) : null}
        <button
          type="submit"
          className="btn btn-primary btn-xs"
          disabled={createMutation.isPending}
        >
          {createMutation.isPending ? "Proposing…" : "Submit proposal"}
        </button>
      </form>
    </details>
  );
}
