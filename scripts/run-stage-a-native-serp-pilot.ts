/**
 * Stage A Native SERP KD bounded live pilot runner (`candidate_a_only`).
 *
 * Default is a dry run: verify the deterministic approval digest, read the local
 * D1 quota and Serper credentials, print readiness, and make ZERO provider or
 * crawler HTTP requests and ZERO DB writes.
 *
 * `--execute` requires ALL THREE of:
 *   --execute
 *   --approval-digest=44d3caa5f116db788dae4de05f821488c90ad2755fc0d337355af05ab12eea36
 *   --confirm-serper-free-balance-gte-20
 *
 * The live run issues at most 20 Serper `/search` requests (1s spacing, 0
 * retries, no `device` field), then a bounded (<=200 URLs / <=600 HTTP
 * requests) robots.txt-compliant public page-structure crawl. OPR, SE Ranking,
 * Mangools, Bright Data and External AI stay at zero requests; Candidate B and
 * the OPR baseline stay synthetic-only.
 *
 * Usage:
 *   pnpm exec tsx scripts/run-stage-a-native-serp-pilot.ts --dry-run
 *   pnpm exec tsx scripts/run-stage-a-native-serp-pilot.ts --execute \
 *     --approval-digest=44d3caa5f116db788dae4de05f821488c90ad2755fc0d337355af05ab12eea36 \
 *     --confirm-serper-free-balance-gte-20
 */
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  buildStageANativeKdPilotPlan,
  STAGE_A_NATIVE_KD_MANIFEST,
} from "@/server/lib/keyword-difficulty/stage-a-native-kd-manifest";
import {
  assertStageAExecutionGate,
  assertStageAPlanDigest,
  collectUniqueOrganicUrls,
  parseStageACliArgs,
  STAGE_A_ORGANIZATION_ID,
  STAGE_A_SERPER_DAILY_LIMIT,
  STAGE_A_SERPER_MONTHLY_LIMIT,
  type CredentialLoadResult,
  type SerperQuotaSnapshot,
} from "./stage-a-live-report-helpers";
import {
  computeSerperAccountHash,
  findStageADatabasePath,
  loadSerperCredentials,
  openStageADatabase,
  readDevVars,
  readSerperQuota,
} from "./stage-a-live-db";
import { crawlSerpUrls } from "./stage-a-live-crawl";
import { buildKeywordScoringResult } from "./stage-a-live-scoring";
import { executeSerper } from "./stage-a-live-serper";
import {
  buildStageABlindedPacket,
  buildStageAReport,
  writeStageAArtifacts,
} from "./stage-a-live-report";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function printDryRun(input: {
  databasePath: string;
  credentials: CredentialLoadResult;
  accountHash: string | null;
  quota: SerperQuotaSnapshot;
}): void {
  const credentialBlockers = input.credentials.ok
    ? []
    : [input.credentials.reason];
  const blockers = [...input.quota.blockers, ...credentialBlockers];
  console.log(
    JSON.stringify(
      {
        mode: "dry_run",
        planDigestVerified: true,
        executionMode: "candidate_a_only",
        manifestKeywords: STAGE_A_NATIVE_KD_MANIFEST.length,
        databasePath: input.databasePath,
        credentials: {
          resolved: input.credentials.ok,
          reason: input.credentials.ok ? null : input.credentials.reason,
          accountHash: input.accountHash,
        },
        quota: input.quota,
        executeReadiness: { ready: blockers.length === 0, blockers },
        networkCalls: 0,
        dbWrites: 0,
        note: "Dry run: no Serper, crawler, OPR, SE Ranking, Mangools, Bright Data, or External AI request was made.",
      },
      null,
      2,
    ),
  );
}

async function main(): Promise<void> {
  const options = parseStageACliArgs(process.argv.slice(2));
  assertStageAExecutionGate(options);

  const plan = buildStageANativeKdPilotPlan({
    oprDerivedUseAuthorized: false,
    serperFreeBalanceVerified: true,
  });
  assertStageAPlanDigest(plan.approvalEnvelope.approvalDigestSha256);

  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  const databasePath = findStageADatabasePath(repoRoot);
  const devVars = readDevVars(repoRoot);
  const startedAt = new Date().toISOString();
  const db = openStageADatabase(databasePath, !options.execute);

  try {
    const credentialsResult = await loadSerperCredentials(db, devVars);
    const credentials = credentialsResult.ok
      ? credentialsResult.credentials
      : null;
    const limits = credentials
      ? {
          dailyLimit: credentials.dailyLimit,
          monthlyLimit: credentials.monthlyLimit,
        }
      : {
          dailyLimit: STAGE_A_SERPER_DAILY_LIMIT,
          monthlyLimit: STAGE_A_SERPER_MONTHLY_LIMIT,
        };
    const quotaAccountHash = credentials
      ? computeSerperAccountHash(credentials.apiKey)
      : null;
    const quota = readSerperQuota(
      db,
      {
        accountHash: quotaAccountHash,
        organizationId: STAGE_A_ORGANIZATION_ID,
      },
      limits,
    );

    if (!options.execute) {
      printDryRun({
        databasePath,
        credentials: credentialsResult,
        accountHash: quotaAccountHash,
        quota,
      });
      return;
    }

    if (!credentialsResult.ok) {
      throw new Error(
        `Stage A execute preflight failed closed: ${credentialsResult.reason}`,
      );
    }
    if (!quota.headroomOk) {
      throw new Error(
        `Stage A execute preflight failed closed: ${quota.blockers.join("; ")}`,
      );
    }
    const accountHash = computeSerperAccountHash(
      credentialsResult.credentials.apiKey,
    );

    const run = await executeSerper({
      db,
      credentials: credentialsResult.credentials,
      accountHash,
    });
    const deduped = collectUniqueOrganicUrls(
      run.keywordSerps.map((entry) => ({
        keyword: entry.row.keyword,
        items: entry.items,
      })),
    );
    const crawl = await crawlSerpUrls(deduped.uniqueUrls, deduped.keywordByUrl);
    crawl.overflowUrlCount = deduped.overflowUrlCount;

    const keywordResults = run.keywordSerps.map((entry) =>
      buildKeywordScoringResult({
        row: entry.row,
        serpObservedAt: entry.serpObservedAt,
        serpFeatures: entry.serpFeatures,
        items: entry.items,
        byUrl: crawl.byUrl,
      }),
    );
    const finishedAt = new Date().toISOString();
    const report = buildStageAReport({
      generatedAt: finishedAt,
      startedAt,
      finishedAt,
      databasePath,
      accountHash,
      quotaBefore: quota,
      serperRun: {
        requestsSent: run.requestsSent,
        creditsReportedTotal: run.creditsReportedTotal,
        creditsFallbackCount: run.creditsFallbackCount,
        stopped: run.stopped,
      },
      crawl,
      keywordResults,
    });
    const packet = buildStageABlindedPacket(run.keywordSerps);
    const artifacts = writeStageAArtifacts(options.outDir, report, packet);

    console.log(
      JSON.stringify(
        {
          mode: "execute",
          requestsSent: run.requestsSent,
          creditsReportedTotal: run.creditsReportedTotal,
          creditsFallbackCount: run.creditsFallbackCount,
          stopped: run.stopped,
          uniqueCrawlUrls: crawl.uniqueUrls.length,
          crawlerHttpRequests: crawl.crawlerHttpRequests,
          keywordsScored: keywordResults.length,
          validationStatus: "validation_pending_human_review",
          artifacts,
        },
        null,
        2,
      ),
    );
  } finally {
    db.close();
  }
}

main().catch((error: unknown) => {
  console.error(`[stage-a-native-serp-pilot] FAILED: ${messageOf(error)}`);
  process.exit(1);
});
