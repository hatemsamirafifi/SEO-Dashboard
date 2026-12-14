import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { FlaskConical } from "lucide-react";
import { getExperimentalCompetitionPreviewFn } from "@/serverFunctions/experimentalCompetitionPreview";
import type {
  ExperimentalCompetitionPreviewResult,
  StageAExperimentalSnapshotSummary,
} from "@/server/features/keywords/services/experimental-competition-preview";
import type { NativeKdRetainedRecord } from "@/server/lib/keyword-difficulty/native-kd-governance";

type Props = {
  projectId: string;
  activeKeyword: string | null;
  locationCode: number;
  languageCode: string;
};

function snapshotKey(summary: StageAExperimentalSnapshotSummary): string {
  return `${summary.keyword}|${summary.locationCode}|${summary.languageCode}`;
}

function parseSnapshotKey(key: string): {
  keyword: string;
  locationCode: number;
  languageCode: string;
} | null {
  if (!key) return null;
  const parts = key.split("|");
  if (parts.length !== 3) return null;
  const locationCode = Number(parts[1]);
  if (!Number.isInteger(locationCode)) return null;
  return { keyword: parts[0], locationCode, languageCode: parts[2] };
}

function PreviewField({
  label,
  value,
  caption,
}: {
  label: string;
  value: ReactNode;
  caption?: string;
}) {
  return (
    <div className="rounded-lg border border-base-300 bg-base-100 p-2.5">
      <dt className="text-[11px] font-medium uppercase tracking-wide text-base-content/60">
        {label}
      </dt>
      <dd
        className="mt-0.5 break-words font-mono text-xs text-base-content"
        dir="auto"
      >
        {value}
      </dd>
      {caption ? (
        <p className="mt-1 text-[11px] text-base-content/50">{caption}</p>
      ) : null}
    </div>
  );
}

function ContributionTable({ snapshot }: { snapshot: NativeKdRetainedRecord }) {
  return (
    <div className="overflow-x-auto">
      <table className="table table-xs">
        <thead>
          <tr>
            <th>Feature</th>
            <th>Normalized (0–1)</th>
            <th>Weight</th>
            <th>Points</th>
            <th>Provenance</th>
          </tr>
        </thead>
        <tbody>
          {snapshot.contributions.map((contribution) => (
            <tr key={contribution.feature}>
              <td className="whitespace-nowrap font-mono">
                {contribution.feature}
              </td>
              <td>{contribution.normalized01}</td>
              <td>{contribution.effectiveWeight}</td>
              <td>{contribution.weightedPoints}</td>
              <td className="min-w-56 text-base-content/70" dir="auto">
                {contribution.provenanceNote}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MatchedSnapshotCard({
  snapshot,
}: {
  snapshot: NativeKdRetainedRecord;
}) {
  const missingEvidence =
    snapshot.missingEvidenceDiagnostics.length === 0
      ? "None"
      : snapshot.missingEvidenceDiagnostics.join(", ");

  return (
    <div
      className="space-y-3 rounded-lg border border-base-300 bg-base-200/50 p-3"
      data-testid="experimental-competition-matched"
    >
      <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
        <PreviewField
          label="Experimental Competition Score (Not Validated KD)"
          value={
            snapshot.experimentalScore === null
              ? "—"
              : snapshot.experimentalScore
          }
        />
        <PreviewField
          label="Evidence confidence"
          value={`${Math.round(snapshot.evidenceConfidence01 * 100)}%`}
          caption={snapshot.confidenceExplanation}
        />
        <PreviewField
          label="Page-structure coverage"
          value={`${Math.round(snapshot.rankWeightedPageCoverage01 * 100)}% across ${snapshot.organicResultCount} organic results`}
        />
        <PreviewField
          label="Missing evidence"
          value={missingEvidence}
          caption={`SERP features: ${snapshot.serpClickOpportunityPressure.status} · rawHtmlArchived: false`}
        />
        <PreviewField label="Model version" value={snapshot.modelVersion} />
        <PreviewField
          label="Snapshot date"
          value={`${snapshot.collectedAt.slice(0, 10)} · expires ${snapshot.expiresAt.slice(0, 10)}`}
        />
        <PreviewField
          label="Market & language"
          value={`${snapshot.countryCode} (${snapshot.locationCode}) · ${snapshot.languageCode}`}
        />
        <PreviewField
          label="Device provenance"
          value="default_unverified_no_device_param (unverified device — not desktop or mobile)"
        />
        <PreviewField
          label="Human validation status"
          value="validation_pending_human_review (pending blinded human review)"
        />
      </dl>
      <ContributionTable snapshot={snapshot} />
    </div>
  );
}

function PreviewResultBody({
  result,
}: {
  result: ExperimentalCompetitionPreviewResult;
}) {
  if (result.status === "ready_select_snapshot") {
    return (
      <div
        className="alert alert-info alert-soft text-xs"
        data-testid="experimental-competition-ready"
      >
        Search a keyword or pick a frozen snapshot above to inspect a historical
        Stage A row. No experimental score is computed for untested keywords.
      </div>
    );
  }

  if (result.status === "unavailable") {
    const requested = result.requested;
    return (
      <div
        className="alert alert-warning alert-soft text-xs"
        data-testid="experimental-competition-unavailable"
      >
        No frozen Stage A result matches (
        <span className="mx-1 font-mono" dir="auto">
          {requested.keyword} · {requested.locationCode ?? "no market"} ·{" "}
          {requested.languageCode ?? "no language"}
        </span>
        ). New experimental scores are not computed automatically.
      </div>
    );
  }

  if (result.status === "matched") {
    return <MatchedSnapshotCard snapshot={result.snapshot} />;
  }

  return null;
}

export function ExperimentalCompetitionPreviewSection({
  projectId,
  activeKeyword,
  locationCode,
  languageCode,
}: Props) {
  const [operatorEnabled, setOperatorEnabled] = useState(false);
  const [selectedSnapshotKey, setSelectedSnapshotKey] = useState("");

  const selectedSnapshot = parseSnapshotKey(selectedSnapshotKey);
  const queryKeyword = selectedSnapshot
    ? selectedSnapshot.keyword
    : activeKeyword;
  const queryLocationCode = selectedSnapshot
    ? selectedSnapshot.locationCode
    : locationCode;
  const queryLanguageCode = selectedSnapshot
    ? selectedSnapshot.languageCode
    : languageCode;

  const previewQuery = useQuery({
    queryKey: [
      "experimental-competition-preview",
      projectId,
      queryKeyword,
      queryLocationCode,
      queryLanguageCode,
    ],
    queryFn: () =>
      getExperimentalCompetitionPreviewFn({
        data: {
          projectId,
          operatorAccessConfirmed: true,
          keyword: queryKeyword,
          locationCode: queryLocationCode,
          languageCode: queryLanguageCode,
        },
      }),
    enabled: operatorEnabled,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  if (!operatorEnabled) {
    return (
      <section
        className="rounded-xl border border-base-300 bg-base-100 p-4"
        data-testid="experimental-competition-preview-gate"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-base-content">
                <FlaskConical className="size-4 shrink-0 text-primary" />
                Experimental Competition Preview
              </h2>
              <span className="badge badge-outline badge-xs">
                Disabled by default
              </span>
              <span className="badge badge-warning badge-outline badge-xs">
                Experimental · Not Validated KD
              </span>
              <span className="badge badge-ghost badge-xs font-mono">
                Engine C: inactive_blocked
              </span>
            </div>
            <p className="max-w-3xl text-xs text-base-content/70">
              Read-only historical Stage A evidence (native_serp_competition_v1,
              2026-12-08). This is not validated Keyword Difficulty and stays
              separate from Mangools KD, SE Ranking KD, and KGR.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-outline gap-2 self-start"
            data-testid="experimental-competition-enable-btn"
            onClick={() => setOperatorEnabled(true)}
          >
            <FlaskConical className="size-4" />
            Enable Experimental Preview
          </button>
        </div>
      </section>
    );
  }

  const snapshots = previewQuery.data?.availableSnapshots ?? [];

  return (
    <section
      className="space-y-3 rounded-xl border border-base-300 bg-base-100 p-4"
      data-testid="experimental-competition-preview-panel"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-base-content">
          <FlaskConical className="size-4 shrink-0 text-primary" />
          Experimental Competition Preview
        </h2>
        <button
          type="button"
          className="btn btn-xs btn-ghost gap-1 self-start"
          data-testid="experimental-competition-disable-btn"
          onClick={() => {
            setOperatorEnabled(false);
            setSelectedSnapshotKey("");
          }}
        >
          Disable Preview
        </button>
      </div>

      <div className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-base-content/80">
        <p className="font-medium text-base-content">
          Experimental only — not validated Keyword Difficulty.
        </p>
        <p>
          Experimental Competition (native_serp_competition_v1) is read-only
          historical Stage A evidence (2026-12-08). It is NOT validated Keyword
          Difficulty and is separate from Mangools KD, SE Ranking KD, and KGR.
          Engine C: inactive_blocked · activationAllowed: false · numericKd:
          null.
        </p>
      </div>

      <label className="flex flex-col gap-1 text-xs font-medium text-base-content/70">
        Historical Snapshot
        <select
          className="select select-bordered select-sm w-full"
          data-testid="experimental-competition-snapshot-select"
          value={selectedSnapshotKey}
          onChange={(event) => setSelectedSnapshotKey(event.target.value)}
        >
          <option value="">Match active Keyword Research query</option>
          {snapshots.map((snapshot) => (
            <option key={snapshotKey(snapshot)} value={snapshotKey(snapshot)}>
              {snapshot.keyword} — {snapshot.countryCode} ·{" "}
              {snapshot.languageCode} · {snapshot.snapshotDate}
            </option>
          ))}
        </select>
      </label>

      {previewQuery.isError ? (
        <div className="alert alert-error alert-soft text-xs">
          Failed to load the experimental preview. This read-only view makes no
          provider calls and no automatic score is generated.
        </div>
      ) : null}

      {previewQuery.data ? (
        <PreviewResultBody result={previewQuery.data} />
      ) : null}
    </section>
  );
}
