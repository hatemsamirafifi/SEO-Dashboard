import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

import {
  NativeKdEvidenceRepository,
  resetNativeKdMemoryStoreForTests,
} from "@/server/features/keywords/repositories/NativeKdEvidenceRepository";
import { makeSyntheticRetainedNativeKdRecord } from "@/server/lib/keyword-difficulty/native-kd-synthetic-fixtures";
import {
  STAGE_A_EXPERIMENTAL_GOVERNANCE,
  STAGE_A_EXPERIMENTAL_PREVIEW_RECORDS,
  STAGE_A_HARDCODED_EVIDENCE_REMOVED,
} from "@/server/lib/keyword-difficulty/stage-a-experimental-preview-data";
import {
  getExperimentalCompetitionPreview,
  normalizeExperimentalPreviewKeyword,
} from "./experimental-competition-preview";

const SYNTHETIC_AR_KEYWORD = "تركيب نجيل صناعي اختباري";
const SYNTHETIC_AR_ORTHOGRAPHIC_VARIANT = "تركيب نجيل صناعى اختبارى";

describe("getExperimentalCompetitionPreview — opt-in gate & removed Stage A hardcoding", () => {
  beforeEach(() => {
    resetNativeKdMemoryStoreForTests();
  });

  it("removes hardcoded live Stage A evidence from application bundle", () => {
    expect(STAGE_A_HARDCODED_EVIDENCE_REMOVED).toBe(true);
    expect(STAGE_A_EXPERIMENTAL_PREVIEW_RECORDS).toEqual([]);
  });

  it("is disabled by default and exposes no snapshots or scores", async () => {
    const result = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: false,
      organizationId: "org-1",
      projectId: "proj-1",
    });

    expect(result.status).toBe("disabled_by_default");
    expect(result.hardcodedLiveEvidenceRemoved).toBe(true);
    expect(result.operatorAccessConfirmed).toBe(false);
    expect(result.snapshot).toBeNull();
    expect(result.availableSnapshots).toEqual([]);
    expect(result.unavailableReason).toBeNull();
    expect(result.requested).toBeNull();
  });

  it("stays disabled even when a keyword, market, and language are supplied", async () => {
    const result = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: false,
      organizationId: "org-1",
      projectId: "proj-1",
      keyword: SYNTHETIC_AR_KEYWORD,
      locationCode: 2818,
      languageCode: "ar",
    });

    expect(result.status).toBe("disabled_by_default");
    expect(result.snapshot).toBeNull();
    expect(result.availableSnapshots).toHaveLength(0);
  });

  it("pins Engine C and governance flags on every response branch", async () => {
    for (const operatorAccessConfirmed of [false, true]) {
      const result = await getExperimentalCompetitionPreview({
        operatorAccessConfirmed,
        organizationId: "org-1",
        projectId: "proj-1",
      });
      expect(result.engineCState).toEqual({
        status: "inactive_blocked",
        activationAllowed: false,
        numericKd: null,
      });
      expect(result.governance).toBe(STAGE_A_EXPERIMENTAL_GOVERNANCE);
      expect(result.hardcodedLiveEvidenceRemoved).toBe(true);
    }
  });
});

describe("getExperimentalCompetitionPreview — governed local retention", () => {
  beforeEach(() => {
    resetNativeKdMemoryStoreForTests();
  });

  it("returns an empty metadata selector before any synthetic or operator record is retained", async () => {
    const result = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: true,
      organizationId: "org-1",
      projectId: "proj-1",
    });

    expect(result.status).toBe("ready_select_snapshot");
    if (result.status !== "ready_select_snapshot") {
      throw new Error("expected ready_select_snapshot");
    }
    expect(result.snapshot).toBeNull();
    expect(result.availableSnapshots).toEqual([]);
  });

  it("matches a retained synthetic record and isolates it by org, project, market, and language", async () => {
    const record = makeSyntheticRetainedNativeKdRecord({
      organizationId: "org-1",
      projectId: "proj-1",
      keyword: SYNTHETIC_AR_KEYWORD,
      countryCode: "EG",
      locationCode: 2818,
      languageCode: "ar",
      experimentalScore: 61.5,
      evidenceConfidence01: 0.81,
    });
    const saved = await NativeKdEvidenceRepository.saveRecord(record);
    expect(saved.persisted).toBe(true);

    const selector = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: true,
      organizationId: "org-1",
      projectId: "proj-1",
    });
    expect(selector.status).toBe("ready_select_snapshot");
    expect(selector.availableSnapshots).toHaveLength(1);
    expect(JSON.stringify(selector.availableSnapshots)).not.toContain("61.5");

    const matched = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: true,
      organizationId: "org-1",
      projectId: "proj-1",
      keyword: SYNTHETIC_AR_KEYWORD,
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(matched.status).toBe("matched");
    if (matched.status !== "matched") throw new Error("expected matched");
    expect(matched.snapshot.experimentalScore).toBe(61.5);
    expect(matched.snapshot.isValidatedKd).toBe(false);
    expect(matched.snapshot.externalAiTransmissionEligible).toBe(false);

    // Orthographic variant normalizes to the same scope
    expect(normalizeExperimentalPreviewKeyword(SYNTHETIC_AR_KEYWORD)).toBe(
      normalizeExperimentalPreviewKeyword(SYNTHETIC_AR_ORTHOGRAPHIC_VARIANT),
    );
    const variantHit = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: true,
      organizationId: "org-1",
      projectId: "proj-1",
      keyword: SYNTHETIC_AR_ORTHOGRAPHIC_VARIANT,
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(variantHit.status).toBe("matched");

    // Cross-market blocked
    const wrongMarket = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: true,
      organizationId: "org-1",
      projectId: "proj-1",
      keyword: SYNTHETIC_AR_KEYWORD,
      locationCode: 2682,
      languageCode: "ar",
    });
    expect(wrongMarket.status).toBe("unavailable");

    // Cross-language blocked
    const wrongLang = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: true,
      organizationId: "org-1",
      projectId: "proj-1",
      keyword: SYNTHETIC_AR_KEYWORD,
      locationCode: 2818,
      languageCode: "en",
    });
    expect(wrongLang.status).toBe("unavailable");

    // Cross-project & cross-org blocked
    const wrongProject = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: true,
      organizationId: "org-1",
      projectId: "proj-2",
      keyword: SYNTHETIC_AR_KEYWORD,
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(wrongProject.status).toBe("unavailable");

    const wrongOrg = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: true,
      organizationId: "org-2",
      projectId: "proj-1",
      keyword: SYNTHETIC_AR_KEYWORD,
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(wrongOrg.status).toBe("unavailable");

    // Purging removes availability immediately
    await NativeKdEvidenceRepository.purgeRecord({
      organizationId: "org-1",
      projectId: "proj-1",
      locationCode: 2818,
      languageCode: "ar",
      keyword: SYNTHETIC_AR_KEYWORD,
    });
    const afterPurge = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: true,
      organizationId: "org-1",
      projectId: "proj-1",
      keyword: SYNTHETIC_AR_KEYWORD,
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(afterPurge.status).toBe("unavailable");
  });
});
