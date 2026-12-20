/**
 * Deterministic offline tests for the 18-command Market-Level KD study CLI.
 * Uses an in-memory StudyCommandIo: no temp disk writes, no network, and only
 * synthetic fixture data. Every live/locked gate must fail closed with zero
 * executed requests and the pinned Engine C state.
 */
import { describe, expect, it } from "vitest";
import {
  MARKET_LEVEL_STUDY_SUBCOMMANDS,
  runMarketLevelStudyCommand,
} from "../../../../scripts/market-level-kd-study-commands";
import {
  computeRawSha256,
  type StudyCommandIo,
  type StudyCommandResult,
} from "../../../../scripts/market-level-kd-study-shared";

const PINNED_ENGINE_C = {
  status: "inactive_blocked",
  activationAllowed: false,
  numericKd: null,
  isValidatedKd: false,
} as const;

const VALID_PROTOCOL = `# Market-Level KD Validation v1
studyId: market-level-kd-validation-v1
candidateVersion: native_serp_competition_v1
authorityMode: serp_only
development: 60
calibration: 60
holdout: 240
N = 360
reviewerCount: 3
adjudicatorCount: 1
engineC: inactive_blocked
`;

const APPROVED_LOCK = {
  protocolApprovalStatus: "approved_and_frozen",
  frozenProtocolSha256: "a".repeat(64),
  holdoutUnlockedForFinalEval: false,
};
const DRAFT_LOCK = {
  protocolApprovalStatus: "draft_unapproved",
  frozenProtocolSha256: null,
  holdoutUnlockedForFinalEval: false,
};

type MemoryIo = { io: StudyCommandIo; files: Map<string, string> };

function createMemoryIo(seed: Record<string, string> = {}): MemoryIo {
  const files = new Map<string, string>(Object.entries(seed));
  return {
    files,
    io: {
      readFileSync: (filePath) => {
        const content = files.get(filePath);
        if (content === undefined) throw new Error(`ENOENT: ${filePath}`);
        return content;
      },
      writeFileSync: (filePath, data) => {
        files.set(filePath, data);
      },
      mkdirSync: () => undefined,
      existsSync: (filePath) => files.has(filePath),
    },
  };
}

function runIn(memory: MemoryIo, argv: string[]): StudyCommandResult {
  return runMarketLevelStudyCommand(argv, memory.io);
}

function run(argv: string[], seed: Record<string, string> = {}) {
  const memory = createMemoryIo(seed);
  return { result: runIn(memory, argv), files: memory.files, memory };
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

function expectPinned(result: StudyCommandResult): void {
  expect(result.payload.engineCState).toEqual(PINNED_ENGINE_C);
  expect(result.payload.executedRequests).toBe(0);
  expect(result.payload.liveNetworkCalls).toBe(0);
}

function reviewCases() {
  return [1, 2, 3].map((index) => ({
    caseId: `synthetic-review-case-${index}`,
    keyword: `synthetic review keyword ${index}`,
    countryCode: index % 2 === 0 ? "SA" : "EG",
    locationCode: index % 2 === 0 ? 2682 : 2818,
    languageCode: "en",
    device: "desktop",
    declaredIntent: "commercial",
    partition: "development",
    serpEvidenceTimestamp: "2026-12-01T09:00:00Z",
    serpSnapshotRows: [
      {
        rank: 1,
        url: `https://first-${index}.example/a`,
        domain: `first-${index}.example`,
        title: "First synthetic result",
        wordCount: 900,
        h1Matched: true,
      },
      {
        rank: 2,
        url: `https://second-${index}.example/b`,
        domain: `second-${index}.example`,
        title: "Second synthetic result",
        wordCount: 640,
        h1Matched: false,
      },
    ],
    dataOrigin: "synthetic_test_fixture",
  }));
}

function evaluationRows(
  partition: "development" | "calibration" | "holdout",
  dataOrigin:
    | "synthetic_test_fixture"
    | "genuine_study" = "synthetic_test_fixture",
) {
  const scores = [90, 70, 50, 30, 10];
  const humans = [5, 4, 3, 2, 1];
  return scores.map((score, index) => ({
    caseId: `synthetic-${partition}-${index}`,
    clusterGroupId: `synthetic-${partition}-cluster-${index}`,
    partition,
    countryCode: index % 2 === 0 ? "EG" : "SA",
    languageCode: "en",
    industry: "synthetic",
    declaredIntent: "commercial",
    candidateScore: score,
    titleBaselineScore: 10,
    domainDiversityBaselineScore: 20,
    humanConsensusOrdinal: humans[index],
    pageStructureCoveragePct: 92,
    dataOrigin,
  }));
}

function evidenceRecords(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    caseId: `synthetic-evidence-${index + 1}`,
    serpEvidenceTimestamp: "2026-12-01T09:00:00Z",
    organicPositions: Array.from({ length: 5 }, (__, position) => ({
      position: position + 1,
      url: `https://position-${position + 1}.example/page`,
      domain: `position-${position + 1}.example`,
    })),
    pageStructureCoveragePct: 90,
    dataOrigin: "synthetic_test_fixture",
  }));
}

function submissionFor(reviewerId: string, caseIds: string[]) {
  return {
    protocolVersion: "market-level-human-review-v1",
    reviewerId,
    workbookSha256: "b".repeat(64),
    submittedAt: "2026-12-17T11:00:00Z",
    humanOnlyAttestation: true,
    noAiAssistanceAttestation: true,
    noExternalKdLookupAttestation: true,
    aiGenerated: false,
    responses: caseIds.map((anonymousCaseId, index) => ({
      anonymousCaseId,
      abstained: false,
      ordinalRating: (index % 3) + 3,
      evidenceSufficient: true,
      reviewerConfidence: 4,
    })),
  };
}

describe("market-level study CLI registry", () => {
  it("exposes all 18 subcommands in protocol order", () => {
    expect(MARKET_LEVEL_STUDY_SUBCOMMANDS).toHaveLength(18);
    expect([...MARKET_LEVEL_STUDY_SUBCOMMANDS]).toEqual([
      "validate-protocol",
      "freeze-protocol",
      "validate-manifest",
      "acquisition-dry-run",
      "provider-preflight",
      "acquire-serp",
      "extract-page-evidence",
      "validate-evidence",
      "generate-review-workbooks",
      "validate-human-submissions",
      "evaluate-agreement",
      "validate-adjudication",
      "investigate-dev",
      "fit-calibration",
      "freeze-model",
      "unlock-holdout",
      "evaluate-holdout",
      "final-decision",
    ]);
  });

  it("returns help for --help, -h, and empty argv with exit 0", () => {
    for (const argv of [["--help"], ["-h"], []]) {
      const { result } = run(argv);
      expect(result.exitCode).toBe(0);
      expect(result.payload.subcommands).toHaveLength(18);
      expectPinned(result);
    }
  });

  it("rejects unknown subcommands with exit 2", () => {
    const { result } = run(["not-a-command"]);
    expect(result.exitCode).toBe(2);
    expect(String(result.payload.error)).toContain("Unknown subcommand");
    expectPinned(result);
  });
});

describe("validate-protocol", () => {
  it("accepts a synthetic, fully marked protocol", () => {
    const { result } = run(["validate-protocol", "--protocol", "protocol.md"], {
      "protocol.md": VALID_PROTOCOL,
    });
    expect(result.exitCode).toBe(0);
    expect(result.payload.valid).toBe(true);
    expect(result.payload.protocolSha256).toBe(
      computeRawSha256(VALID_PROTOCOL),
    );
    expectPinned(result);
  });

  it("rejects a protocol missing required markers", () => {
    const { result } = run(["validate-protocol", "--protocol", "protocol.md"], {
      "protocol.md": "# incomplete protocol\ntotal is 360\n",
    });
    expect(result.exitCode).toBe(2);
    expect(result.payload.valid).toBe(false);
    expectPinned(result);
  });
});

describe("freeze-protocol", () => {
  const sha = computeRawSha256(VALID_PROTOCOL);

  it("previews the draft lock state in dry-run mode", () => {
    const { result } = run(
      ["freeze-protocol", "--protocol", "protocol.md", "--dry-run"],
      { "protocol.md": VALID_PROTOCOL },
    );
    expect(result.exitCode).toBe(0);
    expect(result.payload.dryRun).toBe(true);
    expect(result.payload.lockStatePreview).toEqual({
      protocolApprovalStatus: "draft_unapproved",
      frozenProtocolSha256: null,
      holdoutUnlockedForFinalEval: false,
    });
    expectPinned(result);
  });

  it("fails closed on a SHA-256 mismatch", () => {
    const { result } = run(
      [
        "freeze-protocol",
        "--protocol",
        "protocol.md",
        "--verify-sha256",
        "f".repeat(64),
      ],
      { "protocol.md": VALID_PROTOCOL },
    );
    expect(result.exitCode).toBe(2);
    expect(result.payload.status).toBe("PROTOCOL_SHA256_MISMATCH");
    expectPinned(result);
  });

  it("blocks freezing without owner approval and an out path", () => {
    const { result } = run(["freeze-protocol", "--protocol", "protocol.md"], {
      "protocol.md": VALID_PROTOCOL,
    });
    expect(result.exitCode).toBe(2);
    expect(result.payload.status).toBe(
      "BLOCKED_PROTOCOL_FREEZE_REQUIRES_OWNER_APPROVAL",
    );
    expect(result.payload.unmetPrerequisites).toEqual([
      "owner_approval_ref",
      "out_path",
    ]);
    expectPinned(result);
  });

  it("writes a frozen lock when approval and out path are supplied", () => {
    const { result, files } = run(
      [
        "freeze-protocol",
        "--protocol",
        "protocol.md",
        "--verify-sha256",
        sha.toUpperCase(),
        "--owner-approval-ref",
        "synthetic-owner-ref",
        "--out",
        "frozen-lock.json",
      ],
      { "protocol.md": VALID_PROTOCOL },
    );
    expect(result.exitCode).toBe(0);
    const written = JSON.parse(files.get("frozen-lock.json") ?? "{}");
    expect(written.protocolSha256).toBe(sha);
    expect(written.frozenProtocolSha256).toBe(sha);
    expect(written.protocolApprovalStatus).toBe("approved_and_frozen");
    expect(written.holdoutUnlockedForFinalEval).toBe(false);
    expectPinned(result);
  });
});

describe("validate-manifest", () => {
  const draftManifest = {
    manifestKind: "market_level_acquisition_manifest_draft",
    partitionTargets: { development: 60, calibration: 60, holdout: 240 },
    totalKeywords: 360,
    minimumIndependentClusters: 240,
    cohort60HoldoutReuseAllowed: false,
    dataOrigin: "synthetic_test_fixture",
  };

  it("accepts a valid Option B acquisition manifest draft", () => {
    const { result } = run(["validate-manifest", "--input", "manifest.json"], {
      "manifest.json": json(draftManifest),
    });
    expect(result.exitCode).toBe(0);
    expect(result.payload.valid).toBe(true);
    expectPinned(result);
  });

  it("rejects a draft that violates minimum cluster requirements", () => {
    const { result } = run(["validate-manifest", "--input", "manifest.json"], {
      "manifest.json": json({
        ...draftManifest,
        minimumIndependentClusters: 12,
      }),
    });
    expect(result.exitCode).toBe(2);
    expect(result.payload.valid).toBe(false);
    expectPinned(result);
  });

  it("rejects a 3-wave draft whose Serper budget omits a follow-up wave", () => {
    const { result } = run(["validate-manifest", "--input", "manifest.json"], {
      "manifest.json": json({
        ...draftManifest,
        temporalSampleSize: 90,
        providerBudgets: {
          serper: {
            temporalWaves: ["T0", "T+30d", "T+90d"],
            totalRequests: 473,
          },
        },
      }),
    });
    expect(result.exitCode).toBe(2);
    expect(result.payload.valid).toBe(false);
    expect(result.payload.errors).toEqual(
      expect.arrayContaining([expect.stringContaining("follow-up waves")]),
    );
    expectPinned(result);
  });

  it("accepts a 3-wave Option C draft with full multi-wave Serper budget", () => {
    const { result } = run(["validate-manifest", "--input", "manifest.json"], {
      "manifest.json": json({
        ...draftManifest,
        temporalSampleSize: 240,
        providerBudgets: {
          serper: {
            temporalWaves: ["T0", "T+30d", "T+90d"],
            totalRequests: 882,
          },
        },
      }),
    });
    expect(result.exitCode).toBe(0);
    expect(result.payload.valid).toBe(true);
    expectPinned(result);
  });

  it("routes compiled datasets through leakage validation and fails closed", () => {
    const { result } = run(["validate-manifest", "--input", "dataset.json"], {
      "dataset.json": json({
        cases: [
          {
            candidateId: "synthetic-candidate-1",
            keyword: "synthetic compiled keyword",
            countryCode: "EG",
            locationCode: 2818,
            languageCode: "en",
            industry: "synthetic",
            declaredIntent: "commercial",
            competitionStratum: "moderate",
            tailTier: "mid_tail",
            queryShape: "english",
            dataOrigin: "synthetic_test_fixture",
            partition: "development",
            clusterGroupId: "synthetic-cluster-1",
            serpTopDomains: ["one.example"],
          },
        ],
      }),
    });
    expect(result.exitCode).toBe(2);
    expect(result.payload.valid).toBe(false);
    expectPinned(result);
  });
});

describe("acquisition-dry-run", () => {
  const manifest = {
    partitionTargets: { development: 60, calibration: 60, holdout: 240 },
    totalKeywords: 360,
    minimumIndependentClusters: 240,
  };

  type PublicHtmlEstimate = {
    maxTargetUrls: number;
    estimatedRobotsTxtRequests: number;
    ceilingRobotsTxtRequests: number;
    maxGetRequests: number;
    maxCeilingGetRequests: number;
    perWave: {
      baselineT0: { maxCeilingGets: number; totalEstGets: number };
      followUpSerpOnlyMode: {
        waves: number;
        targetUrlsPerWave: number;
        totalGets: number;
      };
      followUpFullRecrawlSensitivityUpperBound: {
        waves: number;
        targetUrlsTotal: number;
        robotsTxtCeilingTotal: number;
        maxCeilingGetsTotal: number;
      };
    };
  };
  type SerperEstimate = {
    followUpWaves: number;
    totalObservationWaves: number;
    temporalBaseRequests: number;
    temporalBasePerWave: number;
    temporalRetryAllowance: number;
    totalBaseSerpRequests: number;
    totalRequests: number;
    maxRequestCount: number;
    expectedCreditsConsumed: number;
  };
  type AcquisitionEstimates = {
    temporalSampleSize: number;
    serper: SerperEstimate;
    publicHtml: PublicHtmlEstimate;
    excludedProviders: Record<string, number>;
  };

  function dryRun(argv: string[] = [], seed: Record<string, unknown> = {}) {
    const { result } = run(
      ["acquisition-dry-run", "--manifest", "manifest.json", ...argv],
      { "manifest.json": json({ ...manifest, ...seed }) },
    );
    return {
      result,
      estimates: result.payload.estimates as AcquisitionEstimates,
    };
  }

  it("keeps both follow-up waves (T+30d and T+90d) by default", () => {
    const { result, estimates } = dryRun();
    expect(result.exitCode).toBe(0);
    expect(result.payload.followUpWaves).toBe(2);
    expect(result.payload.totalObservationWaves).toBe(3);
    expect(estimates.temporalSampleSize).toBe(90);
    expect(estimates.serper.followUpWaves).toBe(2);
    expect(estimates.serper.totalObservationWaves).toBe(3);
    expect(estimates.serper.temporalBaseRequests).toBe(180);
    expect(estimates.serper.totalBaseSerpRequests).toBe(540);
    expect(estimates.serper.totalRequests).toBe(567);
    expect(estimates.serper.maxRequestCount).toBe(568);
    expect(estimates.excludedProviders).toEqual({
      open_page_rank: 0,
      dataforseo: 0,
      seranking: 0,
      mangools: 0,
    });
    expect(result.payload.globalSharedCachingAllowed).toBe(false);
    expect(result.payload.publicHtmlMaxUrlRequests).toBe(3600);
    expectPinned(result);
  });

  it("reports SERP-only and full-recrawl HTML bounds for every wave", () => {
    const { estimates } = dryRun(["--temporal-sample", "90"]);
    const perWave = estimates.publicHtml.perWave;
    expect(perWave.baselineT0.maxCeilingGets).toBe(4680);
    expect(perWave.followUpSerpOnlyMode).toEqual({
      waves: 2,
      targetUrlsPerWave: 0,
      totalGets: 0,
    });
    expect(perWave.followUpFullRecrawlSensitivityUpperBound).toEqual({
      waves: 2,
      targetUrlsTotal: 1800,
      robotsTxtCeilingTotal: 540,
      maxCeilingGetsTotal: 2340,
    });
  });

  const alternatives = [
    { label: "Option A", temporal: 90, base: 540, total: 567, max: 568 },
    { label: "Option B", temporal: 120, base: 600, total: 630, max: 630 },
    { label: "Option C", temporal: 240, base: 840, total: 882, max: 882 },
    { label: "Option D", temporal: 360, base: 1080, total: 1134, max: 1134 },
  ] as const;

  for (const alternative of alternatives) {
    it(`budgets ${alternative.label} across three observation waves`, () => {
      const { estimates } = dryRun([
        "--temporal-sample",
        String(alternative.temporal),
      ]);
      expect(estimates.temporalSampleSize).toBe(alternative.temporal);
      expect(estimates.serper.temporalBaseRequests).toBe(
        alternative.temporal * 2,
      );
      expect(estimates.serper.totalBaseSerpRequests).toBe(alternative.base);
      expect(estimates.serper.totalRequests).toBe(alternative.total);
      expect(estimates.serper.maxRequestCount).toBe(alternative.max);
      expect(estimates.serper.expectedCreditsConsumed).toBe(alternative.total);
    });
  }

  it("reports Option C holdout bounds in both HTML collection modes", () => {
    const { estimates } = dryRun(["--temporal-sample", "240"]);
    expect(estimates.serper.temporalBaseRequests).toBe(480);
    expect(estimates.publicHtml.maxCeilingGetRequests).toBe(4680);
    const perWave = estimates.publicHtml.perWave;
    expect(perWave.followUpSerpOnlyMode.totalGets).toBe(0);
    expect(
      perWave.followUpFullRecrawlSensitivityUpperBound.targetUrlsTotal,
    ).toBe(4800);
    expect(
      perWave.followUpFullRecrawlSensitivityUpperBound.maxCeilingGetsTotal,
    ).toBe(6240);
  });

  it("drops follow-up waves when --follow-up-waves 0 is passed", () => {
    const { result, estimates } = dryRun([
      "--temporal-sample",
      "240",
      "--follow-up-waves",
      "0",
    ]);
    expect(result.payload.followUpWaves).toBe(0);
    expect(result.payload.totalObservationWaves).toBe(1);
    expect(estimates.serper.temporalBaseRequests).toBe(0);
    expect(estimates.serper.totalBaseSerpRequests).toBe(360);
    expect(estimates.serper.totalRequests).toBe(378);
    expect(estimates.publicHtml.perWave.followUpSerpOnlyMode.totalGets).toBe(0);
  });

  it("auto-detects follow-up waves from declared temporal waves", () => {
    const { result, estimates } = dryRun([], {
      temporalSampleSize: 240,
      temporalWaves: ["T0", "T+30d", "T+90d"],
    });
    expect(result.payload.followUpWaves).toBe(2);
    expect(result.payload.totalObservationWaves).toBe(3);
    expect(estimates.serper.temporalBaseRequests).toBe(480);
    expect(estimates.serper.totalRequests).toBe(882);
  });

  it("honors an explicit temporal sample override", () => {
    const { result, estimates } = dryRun(["--temporal-sample", "12"]);
    expect(result.exitCode).toBe(0);
    expect(estimates.temporalSampleSize).toBe(12);
    expectPinned(result);
  });

  it("rejects a non-integer --follow-up-waves value", () => {
    const { result } = run(
      [
        "acquisition-dry-run",
        "--manifest",
        "manifest.json",
        "--follow-up-waves",
        "lots",
      ],
      { "manifest.json": json(manifest) },
    );
    expect(result.exitCode).toBe(2);
    expect(String(result.payload.error)).toContain("--follow-up-waves");
    expectPinned(result);
  });
});

describe("provider-preflight and live gates", () => {
  it("reports the blocked preflight with written authorization missing", () => {
    const { result } = run(["provider-preflight", "--report-only"]);
    expect(result.exitCode).toBe(0);
    expect(result.payload.blocked).toBe(true);
    expect(result.payload.status).toBe("BLOCKED_PENDING_WRITTEN_AUTHORIZATION");
    expect(result.payload.serperWrittenConfirmationReceived).toBe(false);
    expect(result.payload.globalSharedCachingAllowed).toBe(false);
    const gate = result.payload.activationGate as {
      adrId: string;
      adrStatus: string;
      engineCState: unknown;
      independentUrlAuthoritySourceGate: {
        applicable: boolean;
        verified: boolean | null;
        status: string;
      };
    };
    expect(gate.engineCState).toEqual(PINNED_ENGINE_C);
    expect(gate.adrId).toBe("ADR-NKD-001");
    expect(gate.adrStatus).toBe("approved_enforced");
    expect(gate.independentUrlAuthoritySourceGate).toEqual({
      applicable: false,
      requiredForCandidate: false,
      status: "not_applicable_to_serp_only",
      verified: null,
    });
    expectPinned(result);
  });

  it("exits 2 without --report-only", () => {
    const { result } = run(["provider-preflight"]);
    expect(result.exitCode).toBe(2);
    expect(result.payload.blocked).toBe(true);
    expectPinned(result);
  });

  it("fails closed for acquire-serp", () => {
    const { result } = run(["acquire-serp"]);
    expect(result.exitCode).toBe(2);
    expect(result.payload.status).toBe(
      "BLOCKED_LIVE_ACQUISITION_NOT_AUTHORIZED",
    );
    expect(result.payload.unmetPrerequisites).toEqual([
      "frozen_protocol_sha256",
      "serper_written_authorization",
      "owner_acquisition_budget_approval",
    ]);
    expectPinned(result);
  });

  it("fails closed for extract-page-evidence", () => {
    const { result } = run(["extract-page-evidence"]);
    expect(result.exitCode).toBe(2);
    expect(result.payload.status).toBe("BLOCKED_LIVE_CRAWL_NOT_AUTHORIZED");
    expectPinned(result);
  });
});

describe("validate-evidence", () => {
  it("accepts complete synthetic frozen evidence", () => {
    const { result } = run(["validate-evidence", "--input", "evidence.json"], {
      "evidence.json": json({ records: evidenceRecords(2) }),
    });
    expect(result.exitCode).toBe(0);
    expect(result.payload.valid).toBe(true);
    expectPinned(result);
  });

  it("rejects insufficient organic positions without abstention", () => {
    const record = { ...evidenceRecords(1)[0] };
    record.organicPositions = record.organicPositions.slice(0, 3);
    const { result } = run(["validate-evidence", "--input", "evidence.json"], {
      "evidence.json": json({ records: [record] }),
    });
    expect(result.exitCode).toBe(2);
    expect(result.payload.valid).toBe(false);
    expectPinned(result);
  });
});

describe("generate-review-workbooks", () => {
  it("returns workbook hashes without writing files in dry-run mode", () => {
    const { result, files } = run(
      [
        "generate-review-workbooks",
        "--input",
        "cases.json",
        "--seed",
        "424242",
        "--reviewers",
        "rev-a,rev-b,rev-c",
        "--dry-run",
      ],
      { "cases.json": json({ cases: reviewCases() }) },
    );
    expect(result.exitCode).toBe(0);
    const workbooks = result.payload.workbooks as Array<{
      reviewerId: string;
      workbookSha256: string;
    }>;
    expect(workbooks).toHaveLength(3);
    expect(workbooks.map((item) => item.reviewerId)).toEqual([
      "rev-a",
      "rev-b",
      "rev-c",
    ]);
    expect(
      workbooks.every((item) => /^[0-9a-f]{64}$/u.test(item.workbookSha256)),
    ).toBe(true);
    expect(files.size).toBe(1);
    expectPinned(result);
  });

  it("blocks writing when the out dir is missing or occupied", () => {
    const missing = run(
      [
        "generate-review-workbooks",
        "--input",
        "cases.json",
        "--seed",
        "424242",
        "--reviewers",
        "rev-a,rev-b,rev-c",
      ],
      { "cases.json": json({ cases: reviewCases() }) },
    );
    expect(missing.result.exitCode).toBe(2);

    const occupied = run(
      [
        "generate-review-workbooks",
        "--input",
        "cases.json",
        "--seed",
        "424242",
        "--reviewers",
        "rev-a,rev-b,rev-c",
        "--out-dir",
        "out",
      ],
      {
        "cases.json": json({ cases: reviewCases() }),
        "out/reviewer-1.json": "{}",
      },
    );
    expect(occupied.result.exitCode).toBe(2);
    expect(occupied.result.payload.status).toBe(
      "BLOCKED_REVIEW_WORKBOOK_OUTPUT_EXISTS",
    );
    expectPinned(occupied.result);
  });

  it("writes three workbooks plus the sealed key", () => {
    const { result, files } = run(
      [
        "generate-review-workbooks",
        "--input",
        "cases.json",
        "--seed",
        "424242",
        "--reviewers",
        "rev-a,rev-b,rev-c",
        "--out-dir",
        "out",
      ],
      { "cases.json": json({ cases: reviewCases() }) },
    );
    expect(result.exitCode).toBe(0);
    for (const name of [
      "out/reviewer-1.json",
      "out/reviewer-2.json",
      "out/reviewer-3.json",
      "out/sealed-key.json",
    ]) {
      expect(files.has(name)).toBe(true);
    }
    const workbook = JSON.parse(files.get("out/reviewer-1.json") ?? "{}");
    expect(workbook.cases).toHaveLength(3);
    expect(workbook.cases[0].ordinalRating).toBeNull();
    expectPinned(result);
  });
});

describe("validate-human-submissions", () => {
  it("accepts a submission matching its generated workbook", () => {
    const memory = createMemoryIo({
      "cases.json": json({ cases: reviewCases() }),
    });
    const generated = runIn(memory, [
      "generate-review-workbooks",
      "--input",
      "cases.json",
      "--seed",
      "424242",
      "--reviewers",
      "rev-a,rev-b,rev-c",
      "--out-dir",
      "out",
    ]);
    expect(generated.exitCode).toBe(0);
    const workbook = JSON.parse(
      memory.files.get("out/reviewer-1.json") ?? "{}",
    );
    memory.files.set(
      "submission.json",
      json({
        protocolVersion: "market-level-human-review-v1",
        reviewerId: workbook.reviewerId,
        workbookSha256: workbook.workbookSha256,
        submittedAt: "2026-12-17T11:00:00Z",
        humanOnlyAttestation: true,
        noAiAssistanceAttestation: true,
        noExternalKdLookupAttestation: true,
        aiGenerated: false,
        responses: workbook.cases.map((item: { anonymousCaseId: string }) => ({
          anonymousCaseId: item.anonymousCaseId,
          abstained: false,
          ordinalRating: 3,
          evidenceSufficient: true,
          reviewerConfidence: 4,
        })),
      }),
    );
    const result = runIn(memory, [
      "validate-human-submissions",
      "--workbook",
      "out/reviewer-1.json",
      "--submission",
      "submission.json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.payload.valid).toBe(true);
    expectPinned(result);
  });

  it("fails closed on a workbook SHA-256 mismatch", () => {
    const workbook = {
      reviewerId: "rev-a",
      workbookSha256: "a".repeat(64),
      cases: [{ anonymousCaseId: "MLKD-0001" }],
    };
    const { result } = run(
      [
        "validate-human-submissions",
        "--workbook",
        "workbook.json",
        "--submission",
        "submission.json",
      ],
      {
        "workbook.json": json(workbook),
        "submission.json": json(submissionFor("rev-a", ["MLKD-0001"])),
      },
    );
    expect(result.exitCode).toBe(2);
    expect(result.payload.valid).toBe(false);
    expectPinned(result);
  });
});

describe("evaluate-agreement", () => {
  const caseIds = ["MLKD-0001", "MLKD-0002", "MLKD-0003"];

  it("analyzes three distinct reviewers without claiming empirical ranking", () => {
    const { result } = run(
      ["evaluate-agreement", "--submissions", "submissions.json"],
      {
        "submissions.json": json({
          submissions: [
            submissionFor("rev-a", caseIds),
            submissionFor("rev-b", caseIds),
            submissionFor("rev-c", caseIds),
          ],
        }),
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.payload.reviewerCount).toBe(3);
    expect(result.payload.humanAgreementProvesEmpiricalRanking).toBe(false);
    expectPinned(result);
  });

  it("fails closed when fewer than three reviewers are supplied", () => {
    const { result } = run(
      ["evaluate-agreement", "--submissions", "submissions.json"],
      {
        "submissions.json": json({
          submissions: [submissionFor("rev-a", caseIds)],
        }),
      },
    );
    expect(result.exitCode).toBe(2);
    expectPinned(result);
  });
});

describe("validate-adjudication", () => {
  const adjudication = {
    protocolVersion: "market-level-human-review-v1",
    adjudicatorId: "adj-1",
    humanOnlyAttestation: true,
    noAiAssistanceAttestation: true,
    blindedToModelAndProviderScores: true,
    decisions: [
      { anonymousCaseId: "MLKD-0001", finalOrdinal: 3, rationale: "synthetic" },
    ],
  };

  it("accepts a blinded adjudication without score leakage", () => {
    const { result } = run(
      ["validate-adjudication", "--input", "adjudication.json"],
      { "adjudication.json": json(adjudication) },
    );
    expect(result.exitCode).toBe(0);
    expect(result.payload.valid).toBe(true);
    expect(result.payload.leakageKeys).toEqual([]);
    expectPinned(result);
  });

  it("rejects adjudication containing forbidden score keys", () => {
    const { result } = run(
      ["validate-adjudication", "--input", "adjudication.json"],
      {
        "adjudication.json": json({
          ...adjudication,
          decisions: [
            {
              ...adjudication.decisions[0],
              numericKd: 55,
            },
          ],
        }),
      },
    );
    expect(result.exitCode).toBe(2);
    expect(result.payload.valid).toBe(false);
    expect(result.payload.leakageKeys).toEqual(["decisions[0].numericKd"]);
    expectPinned(result);
  });
});

describe("investigate-dev", () => {
  it("runs a read-only development investigation", () => {
    const { result } = run(["investigate-dev", "--input", "rows.json"], {
      "rows.json": json({ rows: evaluationRows("development") }),
    });
    expect(result.exitCode).toBe(0);
    expect(result.payload.readOnly).toBe(true);
    expect(result.payload.weightsMutated).toBe(false);
    expect(result.payload.partition).toBe("development");
    expectPinned(result);
  });

  it("fails closed when calibration rows are passed", () => {
    const { result } = run(["investigate-dev", "--input", "rows.json"], {
      "rows.json": json({ rows: evaluationRows("calibration") }),
    });
    expect(result.exitCode).toBe(2);
    expectPinned(result);
  });
});

describe("fit-calibration", () => {
  it("allows a tagged synthetic dry run on a draft lock", () => {
    const { result } = run(
      [
        "fit-calibration",
        "--input",
        "rows.json",
        "--lock",
        "lock.json",
        "--synthetic-dry-run",
      ],
      {
        "rows.json": json({ rows: evaluationRows("calibration") }),
        "lock.json": json(DRAFT_LOCK),
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.payload.isSyntheticTestRun).toBe(true);
    expect(result.payload.validForProductionCalibration).toBe(false);
    expect(result.payload.weightsFitted).toBe(false);
    expectPinned(result);
  });

  it("blocks genuine rows without a frozen protocol", () => {
    const { result } = run(
      ["fit-calibration", "--input", "rows.json", "--lock", "lock.json"],
      {
        "rows.json": json({
          rows: evaluationRows("calibration", "genuine_study"),
        }),
        "lock.json": json(DRAFT_LOCK),
      },
    );
    expect(result.exitCode).toBe(2);
    expect(result.payload.blocked).toBe(true);
    expectPinned(result);
  });
});

describe("freeze-model", () => {
  it("freezes a model only when every prerequisite is met", () => {
    const { result, files } = run(
      [
        "freeze-model",
        "--calibration",
        "calibration.json",
        "--lock",
        "lock.json",
        "--owner-approval-ref",
        "synthetic-owner-ref",
        "--model-sha256",
        "c".repeat(64),
        "--out",
        "model-freeze.json",
      ],
      {
        "calibration.json": json({ validForProductionCalibration: true }),
        "lock.json": json(APPROVED_LOCK),
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.payload.modelFrozen).toBe(true);
    expect(result.payload.weightsMutated).toBe(false);
    expect(files.has("model-freeze.json")).toBe(true);
    expectPinned(result);
  });

  it("blocks freezing when the lock or approvals are missing", () => {
    const { result } = run(
      [
        "freeze-model",
        "--calibration",
        "calibration.json",
        "--lock",
        "lock.json",
      ],
      {
        "calibration.json": json({ validForProductionCalibration: false }),
        "lock.json": json(DRAFT_LOCK),
      },
    );
    expect(result.exitCode).toBe(2);
    expect(result.payload.modelFrozen).toBe(false);
    expect(result.payload.status).toBe(
      "BLOCKED_MODEL_FREEZE_PREREQUISITES_UNMET",
    );
    expectPinned(result);
  });
});

describe("unlock-holdout", () => {
  it("unlocks only with reliability thresholds, model freeze, and owner ref", () => {
    const { result, files } = run(
      [
        "unlock-holdout",
        "--lock",
        "lock.json",
        "--reliability",
        "reliability.json",
        "--model-freeze",
        "model-freeze.json",
        "--owner-unlock-ref",
        "synthetic-unlock-ref",
        "--out",
        "unlocked-lock.json",
      ],
      {
        "lock.json": json(APPROVED_LOCK),
        "reliability.json": json({
          meetsProtocolThresholds: {
            alphaPassed: true,
            meanWeightedKappaPassed: true,
            abstentionRatePassed: true,
          },
        }),
        "model-freeze.json": json({ modelFrozen: true }),
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.payload.holdoutUnlockedForFinalEval).toBe(true);
    const written = JSON.parse(files.get("unlocked-lock.json") ?? "{}");
    expect(written.holdoutUnlockedForFinalEval).toBe(true);
    expectPinned(result);
  });

  it("keeps the holdout locked when reliability thresholds fail", () => {
    const { result } = run(
      [
        "unlock-holdout",
        "--lock",
        "lock.json",
        "--reliability",
        "reliability.json",
        "--model-freeze",
        "model-freeze.json",
        "--owner-unlock-ref",
        "synthetic-unlock-ref",
      ],
      {
        "lock.json": json(APPROVED_LOCK),
        "reliability.json": json({
          meetsProtocolThresholds: {
            alphaPassed: false,
            meanWeightedKappaPassed: true,
            abstentionRatePassed: true,
          },
        }),
        "model-freeze.json": json({ modelFrozen: true }),
      },
    );
    expect(result.exitCode).toBe(2);
    expect(result.payload.status).toBe("BLOCKED_HOLDOUT_REMAINS_LOCKED");
    expect(result.payload.holdoutUnlockedForFinalEval).toBe(false);
    expectPinned(result);
  });
});

describe("evaluate-holdout", () => {
  it("allows a tagged synthetic dry run while the holdout is locked", () => {
    const { result } = run(
      [
        "evaluate-holdout",
        "--input",
        "rows.json",
        "--lock",
        "lock.json",
        "--synthetic-dry-run",
      ],
      {
        "rows.json": json({ rows: evaluationRows("holdout") }),
        "lock.json": json(DRAFT_LOCK),
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.payload.partition).toBe("holdout");
    expect(result.payload.isSyntheticTestRun).toBe(true);
    expect(result.payload.validForProductionActivation).toBe(false);
    expect(result.payload.humanAgreementProvesEmpiricalRanking).toBe(false);
    expect(typeof result.payload.reportSha256).toBe("string");
    expectPinned(result);
  });

  it("fails closed for genuine rows on a locked holdout", () => {
    const { result } = run(
      ["evaluate-holdout", "--input", "rows.json", "--lock", "lock.json"],
      {
        "rows.json": json({
          rows: evaluationRows("holdout", "genuine_study"),
        }),
        "lock.json": json(DRAFT_LOCK),
      },
    );
    expect(result.exitCode).toBe(2);
    expect(result.payload.blocked).toBe(true);
    expectPinned(result);
  });
});

describe("final-decision", () => {
  const holdoutReport = {
    reportSha256: "d".repeat(64),
    rankMetrics: { spearmanRho: 0.72, exceedsBothBaselines: true },
  };

  it("never activates and blocks without external criterion validity", () => {
    const { result } = run(
      ["final-decision", "--holdout-report", "holdout.json"],
      { "holdout.json": json(holdoutReport) },
    );
    expect(result.exitCode).toBe(0);
    expect(result.payload.separateOwnerActivationApprovalRequired).toBe(true);
    expect(result.payload.externalCriterionValidityPassed).toBe(false);
    expect(result.payload.humanAgreementAloneInsufficient).toBe(true);
    expect(result.payload.activationAllowed).toBe(false);
    expect(result.payload.blockers).toEqual([
      "external_criterion_validity_missing_human_agreement_alone_insufficient",
    ]);
    expect(result.payload.holdoutSummary).toEqual({
      spearmanRho: 0.72,
      exceedsBothBaselines: true,
      reportSha256: "d".repeat(64),
    });
    expectPinned(result);
  });

  it("still requires separate owner activation with external validity", () => {
    const { result } = run(
      [
        "final-decision",
        "--holdout-report",
        "holdout.json",
        "--external-validity",
        "external.json",
      ],
      {
        "holdout.json": json(holdoutReport),
        "external.json": json({ externalCriterionValidityPassed: true }),
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.payload.externalCriterionValidityPassed).toBe(true);
    expect(result.payload.blockers).toEqual([]);
    expect(result.payload.activationAllowed).toBe(false);
    expectPinned(result);
  });
});
