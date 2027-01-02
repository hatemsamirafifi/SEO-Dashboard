import { AlertTriangle, ExternalLink, Link2 } from "lucide-react";
import type { WordPressPublicApproval } from "@/shared/samWordPressWriteInputs";

function formatValue(value: string | string[] | null): string {
  if (value === null) return "—";
  return Array.isArray(value) ? value.join(", ") : value;
}

export function SamWordPressApprovalDiff({
  approval,
}: {
  approval: WordPressPublicApproval;
}) {
  const { diff } = approval;

  return (
    <div className="space-y-3 text-xs">
      {diff.isPublishedProposalOnly ? (
        <div role="alert" className="alert alert-warning py-2">
          <AlertTriangle className="size-4 shrink-0" />
          <span>
            This WordPress object is <strong>{diff.targetStatus}</strong>.
            Direct mutation of published or non-draft content is disabled in
            Phase 3; this item is stored as a reviewable proposal only.
          </span>
        </div>
      ) : null}

      {diff.highImpactWarnings.length > 0 ? (
        <div role="alert" className="alert alert-error py-2">
          <AlertTriangle className="size-4 shrink-0" />
          <div className="space-y-0.5">
            <p className="font-semibold">High-impact SEO change</p>
            <ul className="list-disc ps-4">
              {diff.highImpactWarnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      <dl className="grid grid-cols-1 gap-2 rounded border border-base-300 bg-base-200/40 p-2 sm:grid-cols-2">
        <div>
          <dt className="text-base-content/60">Site</dt>
          <dd className="break-all font-medium" dir="ltr">
            {approval.siteUrl || approval.siteName || approval.connectionId}
          </dd>
        </div>
        <div>
          <dt className="text-base-content/60">Ability</dt>
          <dd className="font-mono" dir="ltr">
            {approval.abilitySlug}
          </dd>
        </div>
        <div>
          <dt className="text-base-content/60">Target</dt>
          <dd dir="auto">
            {diff.targetTitle ?? approval.targetObjectKind}
            {approval.targetObjectId ? ` (#${approval.targetObjectId})` : ""}
          </dd>
        </div>
        <div>
          <dt className="text-base-content/60">Status / Builder</dt>
          <dd dir="ltr">
            {diff.targetStatus ?? "draft"} · {diff.builder ?? "—"}
          </dd>
        </div>
        <div>
          <dt className="text-base-content/60">Base concurrency token</dt>
          <dd className="break-all font-mono text-[11px]" dir="ltr">
            {approval.baseConcurrencyToken
              ? `${approval.baseConcurrencyToken.slice(0, 16)}…`
              : "New draft"}
          </dd>
        </div>
        <div>
          <dt className="text-base-content/60">Expires</dt>
          <dd dir="ltr">{new Date(approval.expiresAt).toLocaleString()}</dd>
        </div>
      </dl>

      {diff.beforeContentExcerpt !== null ||
      diff.afterContentExcerpt !== null ? (
        <div className="grid gap-2 md:grid-cols-2">
          <div className="space-y-1 rounded border border-base-300 p-2">
            <h5 className="font-medium text-base-content/70">Current</h5>
            <pre
              className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-sans text-xs"
              dir="auto"
            >
              {diff.beforeContentExcerpt ?? "— (new draft)"}
            </pre>
          </div>
          <div className="space-y-1 rounded border border-primary/40 bg-primary/5 p-2">
            <h5 className="font-medium text-primary">Proposed</h5>
            <pre
              className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-sans text-xs"
              dir="auto"
            >
              {diff.afterContentExcerpt ?? "—"}
            </pre>
          </div>
        </div>
      ) : null}

      {diff.seoChanges.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="table table-xs">
            <caption className="text-start font-medium">
              SEO metadata changes
            </caption>
            <thead>
              <tr>
                <th scope="col">Field</th>
                <th scope="col">Action</th>
                <th scope="col">Before</th>
                <th scope="col">After</th>
              </tr>
            </thead>
            <tbody>
              {diff.seoChanges.map((change) => (
                <tr key={change.field}>
                  <td className="font-mono" dir="ltr">
                    {change.field}
                    {change.highImpact ? (
                      <span className="badge badge-xs badge-error ms-1">
                        High impact
                      </span>
                    ) : null}
                  </td>
                  <td>{change.action}</td>
                  <td dir="auto">{formatValue(change.before)}</td>
                  <td dir="auto">{formatValue(change.after)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {diff.linkChanges.length > 0 ? (
        <div className="space-y-1 rounded border border-base-300 p-2">
          <h5 className="flex items-center gap-1 font-medium">
            <Link2 className="size-3.5" />
            Internal link changes
          </h5>
          <ul className="space-y-1">
            {diff.linkChanges.map((link, index) => (
              <li
                key={`${link.op}-${link.anchorText}-${index}`}
                className="flex flex-wrap items-center gap-1.5"
              >
                <span className="badge badge-xs badge-outline">{link.op}</span>
                <span className="font-medium" dir="auto">
                  {link.anchorText}
                </span>
                {link.currentUrl ? (
                  <code className="text-[11px] line-through" dir="ltr">
                    {link.currentUrl}
                  </code>
                ) : null}
                {link.targetUrl ? (
                  <code
                    className="inline-flex items-center gap-0.5 text-[11px] text-primary"
                    dir="ltr"
                  >
                    <ExternalLink className="size-3" />
                    {link.targetUrl}
                  </code>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {approval.verificationStatus === "verified" &&
      approval.executionState === "succeeded" ? (
        <div role="status" className="alert alert-success py-2">
          <span>
            Verified WordPress draft receipt
            {approval.remoteReceiptId ? ` #${approval.remoteReceiptId}` : ""} ·
            object{" "}
            <strong dir="ltr">
              #{approval.remoteObjectId ?? approval.targetObjectId}
            </strong>{" "}
            (status: <code>draft</code>). Publishing and scheduling remain
            disabled in Phase 3.
          </span>
        </div>
      ) : null}
    </div>
  );
}
