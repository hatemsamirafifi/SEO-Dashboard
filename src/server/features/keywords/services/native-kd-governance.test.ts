import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

import {
  NativeKdEvidenceRepository,
  resetNativeKdMemoryStoreForTests,
} from "@/server/features/keywords/repositories/NativeKdEvidenceRepository";
import {
  isRetainedRecordUsable,
  resolveMixedProviderRetentionPolicy,
} from "@/server/lib/keyword-difficulty/native-kd-governance";
import { makeSyntheticRetainedNativeKdRecord } from "@/server/lib/keyword-difficulty/native-kd-synthetic-fixtures";
import { NATIVE_KD_CANDIDATE_A_VERSION } from "@/server/lib/keyword-difficulty/stage-a-native-kd-models";

describe("Native KD Data Governance & Retention Policies", () => {
  beforeEach(() => {
    resetNativeKdMemoryStoreForTests();
  });

  it("fails closed when any source provider has unknown retention permissions", () => {
    const decision = resolveMixedProviderRetentionPolicy({
      providers: ["serper", "unknown_third_party_provider"],
      requestedPolicy: "bounded_local_7d",
    });

    expect(decision.effectivePolicy).toBe("prohibited");
    expect(decision.persistenceAllowed).toBe(false);
    expect(decision.ttlSeconds).toBe(0);
    expect(decision.strictestProvider).toBe("unknown_third_party_provider");
  });

  it("inherits the strictest source restriction across mixed providers", () => {
    const withOprUngranted = resolveMixedProviderRetentionPolicy({
      providers: ["serper", "public_html_structure", "open_page_rank"],
      requestedPolicy: "bounded_local_30d",
      oprDerivedPersistenceAuthorized: false,
    });
    expect(withOprUngranted.effectivePolicy).toBe("request_scoped_only");
    expect(withOprUngranted.persistenceAllowed).toBe(false);
    expect(withOprUngranted.strictestProvider).toBe("open_page_rank");

    const withSeRanking = resolveMixedProviderRetentionPolicy({
      providers: ["serper", "seranking"],
      requestedPolicy: "bounded_local_7d",
    });
    expect(withSeRanking.effectivePolicy).toBe("prohibited");
    expect(withSeRanking.persistenceAllowed).toBe(false);
    expect(withSeRanking.strictestProvider).toBe("seranking");

    const serpPlusHtml = resolveMixedProviderRetentionPolicy({
      providers: ["serper", "public_html_structure"],
      requestedPolicy: "bounded_local_7d",
    });
    expect(serpPlusHtml.effectivePolicy).toBe("bounded_local_7d");
    expect(serpPlusHtml.persistenceAllowed).toBe(true);
    expect(serpPlusHtml.ttlSeconds).toBe(7 * 86_400);
  });

  it("prevents persistence for request_scoped_only and prohibited policies", async () => {
    const reqOnly = makeSyntheticRetainedNativeKdRecord({
      retentionPolicyId: "request_scoped_only",
    });
    const savedReqOnly = await NativeKdEvidenceRepository.saveRecord(reqOnly);
    expect(savedReqOnly.persisted).toBe(false);

    const prohibited = makeSyntheticRetainedNativeKdRecord({
      retentionPolicyId: "prohibited",
    });
    const savedProhibited =
      await NativeKdEvidenceRepository.saveRecord(prohibited);
    expect(savedProhibited.persisted).toBe(false);

    const listed = await NativeKdEvidenceRepository.listProjectRecords({
      organizationId: reqOnly.organizationId,
      projectId: reqOnly.projectId,
    });
    expect(listed).toEqual([]);
  });

  it("does not serve expired or revoked retained records", async () => {
    const expiring = makeSyntheticRetainedNativeKdRecord({
      organizationId: "org-gov",
      projectId: "proj-gov",
      keyword: "synthetic expired surface keyword",
      collectedAt: "2026-12-01T00:00:00.000Z",
      expiresAt: "2026-12-02T00:00:00.000Z",
    });
    // Check direct usability predicate before and after expiration
    expect(
      isRetainedRecordUsable(expiring, {
        organizationId: "org-gov",
        projectId: "proj-gov",
        now: new Date("2026-12-01T12:00:00.000Z"),
      }),
    ).toEqual({ usable: true, reason: "fresh" });

    expect(
      isRetainedRecordUsable(expiring, {
        organizationId: "org-gov",
        projectId: "proj-gov",
        now: new Date("2026-12-03T00:00:00.000Z"),
      }),
    ).toEqual({ usable: false, reason: "expired" });

    // Save a future-valid record, verify fresh, revoke it, verify unavailable
    const futureValid = makeSyntheticRetainedNativeKdRecord({
      organizationId: "org-gov",
      projectId: "proj-gov",
      keyword: "synthetic active surface keyword",
    });
    const saveRes = await NativeKdEvidenceRepository.saveRecord(futureValid);
    expect(saveRes.persisted).toBe(true);

    const revokedOk = await NativeKdEvidenceRepository.revokeRecord({
      organizationId: "org-gov",
      projectId: "proj-gov",
      locationCode: futureValid.locationCode,
      languageCode: futureValid.languageCode,
      keyword: futureValid.keyword,
    });
    expect(revokedOk).toBe(true);

    const lookupAfterRevoke = await NativeKdEvidenceRepository.getRecord({
      organizationId: "org-gov",
      projectId: "proj-gov",
      locationCode: futureValid.locationCode,
      languageCode: futureValid.languageCode,
      keyword: futureValid.keyword,
    });
    expect(lookupAfterRevoke).toEqual({ status: "revoked", record: null });
  });

  it("enforces strict cross-org, cross-project, and cross-market isolation", async () => {
    const rec = makeSyntheticRetainedNativeKdRecord({
      organizationId: "org-alpha",
      projectId: "proj-alpha",
      locationCode: 2818,
      countryCode: "EG",
      languageCode: "en",
      keyword: "synthetic sports turf",
    });
    await NativeKdEvidenceRepository.saveRecord(rec);

    expect(
      await NativeKdEvidenceRepository.getRecord({
        organizationId: "org-beta",
        projectId: "proj-alpha",
        locationCode: 2818,
        languageCode: "en",
        keyword: "synthetic sports turf",
      }),
    ).toEqual({ status: "missing", record: null });

    expect(
      await NativeKdEvidenceRepository.getRecord({
        organizationId: "org-alpha",
        projectId: "proj-beta",
        locationCode: 2818,
        languageCode: "en",
        keyword: "synthetic sports turf",
      }),
    ).toEqual({ status: "missing", record: null });

    expect(
      await NativeKdEvidenceRepository.getRecord({
        organizationId: "org-alpha",
        projectId: "proj-alpha",
        locationCode: 2682,
        languageCode: "en",
        keyword: "synthetic sports turf",
      }),
    ).toEqual({ status: "missing", record: null });
  });

  it("always marks retained records externalAiTransmissionEligible: false and never embeds Stage A live rows in synthetic fixtures", () => {
    const rec = makeSyntheticRetainedNativeKdRecord();
    expect(rec.externalAiTransmissionEligible).toBe(false);
    expect(rec.rawHtmlArchived).toBe(false);
    expect(rec.rawProviderPayloadArchived).toBe(false);
    expect(rec.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });

    const fixtureSource = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/server/lib/keyword-difficulty/native-kd-synthetic-fixtures.ts",
      ),
      "utf8",
    );
    expect(fixtureSource).not.toContain("2026-12-08T20:19:48.520Z");
    expect(fixtureSource).not.toContain("إنشاء ملاعب صناعية");
    expect(fixtureSource).not.toContain("KW-");
    expect(NATIVE_KD_CANDIDATE_A_VERSION).toBe("native_serp_competition_v1");
  });
});
