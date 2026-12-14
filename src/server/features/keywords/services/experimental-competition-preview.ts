import {
  NativeKdEvidenceRepository,
  type NativeKdScopeInput,
} from "@/server/features/keywords/repositories/NativeKdEvidenceRepository";
import type { NativeKdRetainedRecord } from "@/server/lib/keyword-difficulty/native-kd-governance";
import { normalizeNativeKdText } from "@/server/lib/keyword-difficulty/native-kd-v2-arabic";
import {
  STAGE_A_EXPERIMENTAL_GOVERNANCE,
  STAGE_A_HARDCODED_EVIDENCE_REMOVED,
  type StageAExperimentalEngineCState,
  type StageAExperimentalGovernance,
} from "@/server/lib/keyword-difficulty/stage-a-experimental-preview-data";

export type StageAExperimentalSnapshotSummary = {
  keyword: string;
  countryCode: "EG" | "SA";
  locationCode: 2818 | 2682;
  languageCode: "ar" | "en";
  snapshotDate: string;
};

export type ExperimentalPreviewRequestedScope = {
  keyword: string;
  locationCode: number | null;
  languageCode: string | null;
};

type PreviewGovernanceFields = {
  engineCState: StageAExperimentalEngineCState;
  governance: StageAExperimentalGovernance;
  hardcodedLiveEvidenceRemoved: true;
};

export type ExperimentalCompetitionPreviewResult =
  | (PreviewGovernanceFields & {
      status: "disabled_by_default";
      operatorAccessConfirmed: false;
      snapshot: null;
      availableSnapshots: readonly [];
      unavailableReason: null;
      requested: null;
    })
  | (PreviewGovernanceFields & {
      status: "ready_select_snapshot";
      operatorAccessConfirmed: true;
      snapshot: null;
      availableSnapshots: readonly StageAExperimentalSnapshotSummary[];
      unavailableReason: null;
      requested: null;
    })
  | (PreviewGovernanceFields & {
      status: "matched";
      operatorAccessConfirmed: true;
      snapshot: NativeKdRetainedRecord;
      availableSnapshots: readonly StageAExperimentalSnapshotSummary[];
      unavailableReason: null;
      requested: ExperimentalPreviewRequestedScope;
    })
  | (PreviewGovernanceFields & {
      status: "unavailable";
      operatorAccessConfirmed: true;
      snapshot: null;
      availableSnapshots: readonly StageAExperimentalSnapshotSummary[];
      unavailableReason: string;
      requested: ExperimentalPreviewRequestedScope;
    });

const UNAVAILABLE_REASON =
  "No governed local Native KD record matches this project, keyword, market, and language (or existing evidence expired). Use explicit operator calculation to analyze new keywords.";

export const normalizeExperimentalPreviewKeyword = normalizeNativeKdText;

function summarizeRecord(
  record: NativeKdRetainedRecord,
): StageAExperimentalSnapshotSummary {
  return {
    keyword: record.keyword,
    countryCode: record.countryCode,
    locationCode: record.locationCode,
    languageCode: record.languageCode,
    snapshotDate: record.collectedAt.slice(0, 10),
  };
}

export async function getExperimentalCompetitionPreview(input: {
  operatorAccessConfirmed: boolean;
  organizationId: string;
  projectId: string;
  keyword?: string | null;
  locationCode?: number | null;
  languageCode?: string | null;
  now?: Date;
}): Promise<ExperimentalCompetitionPreviewResult> {
  const governanceFields: PreviewGovernanceFields = {
    engineCState: STAGE_A_EXPERIMENTAL_GOVERNANCE.engineCState,
    governance: STAGE_A_EXPERIMENTAL_GOVERNANCE,
    hardcodedLiveEvidenceRemoved: STAGE_A_HARDCODED_EVIDENCE_REMOVED,
  };

  if (!input.operatorAccessConfirmed) {
    return {
      status: "disabled_by_default",
      operatorAccessConfirmed: false,
      snapshot: null,
      availableSnapshots: [],
      unavailableReason: null,
      requested: null,
      ...governanceFields,
    };
  }

  const retained = await NativeKdEvidenceRepository.listProjectRecords({
    organizationId: input.organizationId,
    projectId: input.projectId,
    now: input.now,
  });
  const availableSnapshots = retained.map(summarizeRecord);
  const keyword = input.keyword?.trim() ?? "";

  if (!keyword) {
    return {
      status: "ready_select_snapshot",
      operatorAccessConfirmed: true,
      snapshot: null,
      availableSnapshots,
      unavailableReason: null,
      requested: null,
      ...governanceFields,
    };
  }

  const requested: ExperimentalPreviewRequestedScope = {
    keyword,
    locationCode: input.locationCode ?? null,
    languageCode: input.languageCode ?? null,
  };

  const validMarket =
    input.locationCode === 2818 || input.locationCode === 2682
      ? input.locationCode
      : null;
  const lang = input.languageCode?.trim().toLowerCase();
  const validLang = lang === "ar" || lang === "en" ? lang : null;

  if (validMarket !== null && validLang !== null) {
    const scope: NativeKdScopeInput = {
      organizationId: input.organizationId,
      projectId: input.projectId,
      locationCode: validMarket,
      languageCode: validLang,
      keyword,
    };
    const lookup = await NativeKdEvidenceRepository.getRecord(scope, input.now);
    if (lookup.status === "fresh") {
      return {
        status: "matched",
        operatorAccessConfirmed: true,
        snapshot: lookup.record,
        availableSnapshots,
        unavailableReason: null,
        requested,
        ...governanceFields,
      };
    }
  }

  return {
    status: "unavailable",
    operatorAccessConfirmed: true,
    snapshot: null,
    availableSnapshots,
    unavailableReason: UNAVAILABLE_REASON,
    requested,
    ...governanceFields,
  };
}
