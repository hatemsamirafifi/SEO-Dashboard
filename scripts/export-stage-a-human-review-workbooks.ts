/**
 * Export two strictly blinded, independently randomized Stage A human-review
 * `.xlsx` workbooks plus a non-reviewer manifest and report corrections.
 * Zero network calls and zero DB writes. Reviewer workbooks read only the
 * frozen packets file; the report is used only for the separate corrections
 * file and the post-export leakage self-check.
 *
 * Usage:
 *   pnpm exec tsx scripts/export-stage-a-human-review-workbooks.ts \
 *     [--packets=<json>] [--report=<json>] [--out-dir=<dir>]
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  readXlsxFile,
  writeXlsxFile,
  type XlsxCellStyle,
  type XlsxCellValue,
  type XlsxSheetInput,
  type XlsxValidation,
} from "./stage-a-xlsx-codec";

const DEFAULT_PACKETS =
  "/home/hatem/.gemini/antigravity/brain/7f3ded2b-7e5a-41c7-b163-bf15cf4fe29a/scratch/stage-a-live-run/stage-a-blinded-human-review-packets.json";
const DEFAULT_REPORT =
  "/home/hatem/.gemini/antigravity/brain/7f3ded2b-7e5a-41c7-b163-bf15cf4fe29a/scratch/stage-a-live-run/stage-a-experimental-scoring-report.json";
const DEFAULT_OUT_DIR =
  "/home/hatem/.gemini/antigravity/brain/7f3ded2b-7e5a-41c7-b163-bf15cf4fe29a/scratch/stage-a-human-validation";

type SerpRow = { rank: number; url: string; domain: string; title: string };
type PacketItem = {
  keywordId: string;
  keyword: string;
  countryCode: string;
  locationCode: number;
  languageCode: string;
  serperDeviceProvenance: string;
  declaredIntent: string;
  serpSnapshotRows: SerpRow[];
};
type ReviewPackets = { protocolVersion: string; items: PacketItem[] };
type ReportResult = {
  keywordId: string;
  candidateA: {
    score: number | null;
    rootUrlShare01: number;
    contributions: { feature: string; normalized01: number }[];
  };
  baselineTitleRelevance: { score: number | null };
};
type Report = {
  candidateAVsTitleBaseline: { spearmanRho: number };
  engineCState: {
    status: string;
    activationAllowed: boolean;
    numericKd: number | null;
  };
  keywordResults: ReportResult[];
};
type CliOptions = { packets: string; report: string; outDir: string };
type BasePair = {
  pairId: string;
  market: string;
  keywordX: PacketItem;
  keywordY: PacketItem;
};
type PresentedPair = {
  pairOrder: number;
  pairId: string;
  market: string;
  keywordA: PacketItem;
  keywordB: PacketItem;
};
type ManifestPair = {
  pairOrder: number;
  pairId: string;
  market: string;
  keywordAId: string;
  keywordBId: string;
  anonymousKeywordAId: string;
  anonymousKeywordBId: string;
};
type Manifest = {
  protocolVersion: string;
  generatedAt: string;
  approvalNotice: string;
  idMap: {
    keywordId: string;
    anonymousKeywordId: string;
    countryCode: string;
    declaredIntent: string;
    keyword: string;
  }[];
  reviewerOrders: { reviewer1: string[]; reviewer2: string[] };
  pairwiseMap: { reviewer1: ManifestPair[]; reviewer2: ManifestPair[] };
  workbookSha256: {
    reviewer1: { file: string; sha256: string };
    reviewer2: { file: string; sha256: string };
  };
};
type Corrections = {
  generatedAt: string;
  sourceReport: string;
  rootUrlShare01Zero: {
    count: number;
    total: number;
    display: string;
    nonSaturatedKeywordIds: string[];
  };
  domainDiversity01Saturated: { count: number; total: number; display: string };
  serpFeatureProvenance: {
    observedSerpFeatureDetectionStatus: string;
    explanation: string;
  };
  candidateAVsTitleBaseline: {
    spearmanRho: number;
    framing: string;
    note: string;
  };
  engineCState: {
    status: string;
    activationAllowed: boolean;
    numericKd: number | null;
  };
};
type Cell = { value: XlsxCellValue; style?: XlsxCellStyle };

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    packets: DEFAULT_PACKETS,
    report: DEFAULT_REPORT,
    outDir: DEFAULT_OUT_DIR,
  };
  for (const arg of argv) {
    if (arg.startsWith("--packets="))
      options.packets = arg.slice("--packets=".length);
    else if (arg.startsWith("--report="))
      options.report = arg.slice("--report=".length);
    else if (arg.startsWith("--out-dir="))
      options.outDir = arg.slice("--out-dir=".length);
  }
  return options;
}

function anonymousKeywordId(keywordId: string): string {
  return `KW-${createHash("sha256").update(`stage-a-anon-v1:${keywordId}`).digest("hex").slice(0, 6).toUpperCase()}`;
}

function seedFrom(label: string): number {
  return createHash("sha256").update(label).digest().readUInt32BE(0);
}

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(rng() * (index + 1));
    [out[index], out[swap]] = [out[swap], out[index]];
  }
  return out;
}

function sameOrder(
  left: readonly PacketItem[],
  right: readonly PacketItem[],
): boolean {
  return (
    left.map((item) => item.keywordId).join("|") ===
    right.map((item) => item.keywordId).join("|")
  );
}

function buildBasePairs(items: readonly PacketItem[]): BasePair[] {
  const pairs: BasePair[] = [];
  for (const market of ["EG", "SA"] as const) {
    const group = items
      .filter((item) => item.countryCode === market)
      .sort((a, b) => a.keywordId.localeCompare(b.keywordId));
    for (let index = 0; index < group.length; index += 2) {
      const keywordX = group[index];
      const keywordY = group[index + 1];
      if (!keywordX || !keywordY)
        throw new Error(`Unpaired ${market} keyword at index ${index}`);
      pairs.push({
        pairId: `PAIR-${market}-${String(index / 2 + 1).padStart(2, "0")}`,
        market,
        keywordX,
        keywordY,
      });
    }
  }
  return pairs;
}

function presentPairs(
  basePairs: readonly BasePair[],
  reviewer: number,
): PresentedPair[] {
  const rng = makeRng(seedFrom(`stage-a-reviewer-${reviewer}-pairs`));
  return shuffle(basePairs, rng).map((pair, index) => {
    const flip = rng() < 0.5;
    return {
      pairOrder: index + 1,
      pairId: pair.pairId,
      market: pair.market,
      keywordA: flip ? pair.keywordY : pair.keywordX,
      keywordB: flip ? pair.keywordX : pair.keywordY,
    };
  });
}

function isRootUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.pathname === "" || parsed.pathname === "/";
  } catch {
    return false;
  }
}

function pageEvidenceSummary(rows: readonly SerpRow[]): string {
  const uniqueDomains = new Set(rows.map((row) => row.domain.toLowerCase()))
    .size;
  const rootHomepages = rows.filter((row) => isRootUrl(row.url)).length;
  return `Organic_Results: ${rows.length} | Unique_Domains: ${uniqueDomains} | Root_Homepages: ${rootHomepages} | Deep_Pages: ${rows.length - rootHomepages} | Raw_HTML_Archived: No (Titles, URLs & Domain Types Only)`;
}

function topOrganicLines(rows: readonly SerpRow[]): string {
  return [...rows]
    .sort((a, b) => a.rank - b.rank)
    .map((row) => `[${row.rank}] ${row.domain} — ${row.title} (${row.url})`)
    .join("\n");
}

const text = (value: XlsxCellValue, style?: XlsxCellStyle): Cell => ({
  value,
  style,
});
const col = (header: string, width: number, style?: XlsxCellStyle) => ({
  header,
  width,
  style,
});

function buildInstructionsSheet(
  reviewer: number,
  packets: ReviewPackets,
): XlsxSheetInput {
  const spec: [string, string, XlsxCellStyle?, XlsxCellStyle?][] = [
    ["Stage A Native KD — Blinded Human Review Workbook", "", "title"],
    ["Protocol", packets.protocolVersion],
    ["Reviewer slot", `Reviewer ${reviewer}`],
    ["Blinding notice", ""],
    [
      "Hidden from reviewers",
      "Candidate A/B scores, baseline scores, Mangools KD, SE Ranking KD, peer reviewer ratings, experimental feature contributions.",
    ],
    [
      "Prohibited",
      "AI-generated labels; cross-reviewer discussion prior to submission.",
    ],
    [
      "Defined Reference Website Capability",
      "A small, clean regional business/editorial website in Egypt or Saudi Arabia with ~15–30 referring domains, clean technical/on-page SEO, modest brand recognition, and a 6-month focused content budget aiming to reach Google Top 10 within 3–6 months.",
    ],
    [
      "Ordinal Difficulty Scale (1–5)",
      "1 = Very Easy; 2 = Easy; 3 = Moderate; 4 = Hard; 5 = Very Hard / Unlikely in 6 months without high authority.",
    ],
    [
      "Insufficient evidence",
      "Set Insufficient_Evidence = Yes when the evidence cannot support a difficulty rating.",
    ],
    [
      "Reviewer Confidence Scale (1–5)",
      "1 = Guess / very low; 3 = Moderate; 5 = Very high certainty.",
    ],
    [
      "Device & SERP Feature Provenance Disclosure",
      "Device provenance: default_unverified_no_device_param. Raw HTML was not archived. Absence of ad/pack columns in the snapshot does NOT mean live SERPs lacked ads or SERP features.",
    ],
    [
      "Submission instructions",
      "Rate all 20 keywords, complete all 10 pairwise comparisons, then fill the attestation below. Do not use AI to generate ratings.",
    ],
    ["", ""],
    ["Reviewer Attestation", "", "title"],
    ["Reviewer_ID", "", "default", "input"],
    ["Date_Completed_YYYY_MM_DD", "", "default", "input"],
    ["Human_Only_Attestation_Yes_No", "", "default", "input"],
    [
      "Attestation statement",
      "I confirm these ratings were produced by me as a human reviewer without AI generation.",
      "note",
      "note",
    ],
  ];
  const rows = spec.map(([label, entry, labelStyle, entryStyle]) => [
    text(label, labelStyle),
    text(entry, entryStyle),
  ]);
  const attestationRow =
    rows.findIndex((row) => row[0].value === "Human_Only_Attestation_Yes_No") +
    2;
  const validations: XlsxValidation[] = [
    {
      sqref: `B${attestationRow}:B${attestationRow}`,
      formulaListCsv: "Yes,No",
    },
  ];
  return {
    name: "Instructions & Rubric",
    columns: [col("Field", 38), col("Entry", 110)],
    rows,
    validations,
  };
}

function buildRatingsSheet(
  order: readonly PacketItem[],
  anon: ReadonlyMap<string, string>,
): XlsxSheetInput {
  const rows = order.map((item, index) => [
    text(index + 1),
    text(anon.get(item.keywordId) ?? ""),
    text(item.keyword, item.languageCode === "ar" ? "rtl" : "default"),
    text(item.countryCode),
    text(item.languageCode),
    text(item.declaredIntent),
    text(item.serperDeviceProvenance),
    text(pageEvidenceSummary(item.serpSnapshotRows)),
    text(topOrganicLines(item.serpSnapshotRows)),
    text("", "input"),
    text("", "input"),
    text("", "input"),
    text("", "input"),
  ]);
  return {
    name: "Keyword Ratings",
    freezeTopRow: true,
    columns: [
      col("Review_Order", 10),
      col("Anonymous_Keyword_ID", 20),
      col("Keyword", 34),
      col("Market", 8),
      col("Language", 9),
      col("Search_Intent", 15),
      col("Device_Provenance", 30),
      col("Permitted_Page_Evidence_Summary", 62),
      col("Top_Organic_URLs_And_Titles", 70),
      col("Difficulty_Rating_1_to_5", 14, "input"),
      col("Insufficient_Evidence", 14, "input"),
      col("Reviewer_Confidence_1_to_5", 14, "input"),
      col("Reasoning_Notes", 42, "input"),
    ],
    rows,
    validations: [
      { sqref: "J2:J21", formulaListCsv: "1,2,3,4,5" },
      { sqref: "K2:K21", formulaListCsv: "No,Yes" },
      { sqref: "L2:L21", formulaListCsv: "1,2,3,4,5" },
    ],
  };
}

function buildEvidenceSheet(
  order: readonly PacketItem[],
  anon: ReadonlyMap<string, string>,
): XlsxSheetInput {
  const rows: Cell[][] = [];
  order.forEach((item, index) => {
    for (const serpRow of [...item.serpSnapshotRows].sort(
      (a, b) => a.rank - b.rank,
    )) {
      rows.push([
        text(index + 1),
        text(anon.get(item.keywordId) ?? ""),
        text(item.keyword, item.languageCode === "ar" ? "rtl" : "default"),
        text(item.countryCode),
        text(serpRow.rank),
        text(serpRow.domain),
        text(isRootUrl(serpRow.url) ? "Root / Homepage" : "Deep Page"),
        text(serpRow.title, item.languageCode === "ar" ? "rtl" : "default"),
        text(serpRow.url),
        text("SERP snapshot row only; no model score or provider KD shown."),
      ]);
    }
  });
  return {
    name: "SERP & Page Evidence",
    freezeTopRow: true,
    columns: [
      col("Review_Order", 10),
      col("Anonymous_Keyword_ID", 20),
      col("Keyword", 34),
      col("Market", 8),
      col("Rank", 7),
      col("Domain", 28),
      col("Page_Type", 16),
      col("Title", 58),
      col("URL", 70),
      col("Permitted_Evidence_Note", 42),
    ],
    rows,
  };
}

function buildPairwiseSheet(
  pairs: readonly PresentedPair[],
  anon: ReadonlyMap<string, string>,
): XlsxSheetInput {
  const rows = pairs.map((pair) => [
    text(pair.pairOrder),
    text(pair.pairId),
    text(pair.market),
    text(anon.get(pair.keywordA.keywordId) ?? ""),
    text(
      pair.keywordA.keyword,
      pair.keywordA.languageCode === "ar" ? "rtl" : "default",
    ),
    text(pair.keywordA.declaredIntent),
    text(anon.get(pair.keywordB.keywordId) ?? ""),
    text(
      pair.keywordB.keyword,
      pair.keywordB.languageCode === "ar" ? "rtl" : "default",
    ),
    text(pair.keywordB.declaredIntent),
    text("", "input"),
    text("", "input"),
    text("", "input"),
  ]);
  return {
    name: "Pairwise Comparisons",
    freezeTopRow: true,
    columns: [
      col("Pair_Order", 9),
      col("Pair_ID", 14),
      col("Market", 8),
      col("Keyword_A_ID", 20),
      col("Keyword_A", 30),
      col("Intent_A", 14),
      col("Keyword_B_ID", 20),
      col("Keyword_B", 30),
      col("Intent_B", 14),
      col("Harder_Keyword_Choice", 22, "input"),
      col("Pairwise_Confidence_1_to_5", 16, "input"),
      col("Pairwise_Reasoning_Notes", 42, "input"),
    ],
    rows,
    validations: [
      {
        sqref: "J2:J11",
        formulaListCsv: "A_Harder,B_Harder,Roughly_Equal,Insufficient_Evidence",
      },
      { sqref: "K2:K11", formulaListCsv: "1,2,3,4,5" },
    ],
  };
}

function buildManifest(input: {
  packets: ReviewPackets;
  reviewer1Order: readonly PacketItem[];
  reviewer2Order: readonly PacketItem[];
  pairs1: readonly PresentedPair[];
  pairs2: readonly PresentedPair[];
  anon: ReadonlyMap<string, string>;
  workbookSha256: Manifest["workbookSha256"];
}): Manifest {
  const toManifestPair = (pair: PresentedPair): ManifestPair => ({
    pairOrder: pair.pairOrder,
    pairId: pair.pairId,
    market: pair.market,
    keywordAId: pair.keywordA.keywordId,
    keywordBId: pair.keywordB.keywordId,
    anonymousKeywordAId: input.anon.get(pair.keywordA.keywordId) ?? "",
    anonymousKeywordBId: input.anon.get(pair.keywordB.keywordId) ?? "",
  });
  return {
    protocolVersion: input.packets.protocolVersion,
    generatedAt: new Date().toISOString(),
    approvalNotice:
      "Reviewer workbooks are blinded and independently randomized. Do not share or compare ratings before both submissions are complete. This manifest is not part of the reviewer workbooks.",
    idMap: input.packets.items
      .map((item) => ({
        keywordId: item.keywordId,
        anonymousKeywordId: input.anon.get(item.keywordId) ?? "",
        countryCode: item.countryCode,
        declaredIntent: item.declaredIntent,
        keyword: item.keyword,
      }))
      .sort((a, b) => a.keywordId.localeCompare(b.keywordId)),
    reviewerOrders: {
      reviewer1: input.reviewer1Order.map(
        (item) => input.anon.get(item.keywordId) ?? "",
      ),
      reviewer2: input.reviewer2Order.map(
        (item) => input.anon.get(item.keywordId) ?? "",
      ),
    },
    pairwiseMap: {
      reviewer1: input.pairs1.map(toManifestPair),
      reviewer2: input.pairs2.map(toManifestPair),
    },
    workbookSha256: input.workbookSha256,
  };
}

function buildCorrections(report: Report, reportPath: string): Corrections {
  const total = report.keywordResults.length;
  const zeroRoot = report.keywordResults.filter(
    (result) => result.candidateA.rootUrlShare01 === 0,
  );
  const nonSaturated = report.keywordResults
    .filter((result) => result.candidateA.rootUrlShare01 !== 0)
    .map((result) => result.keywordId);
  const saturatedDiversity = report.keywordResults.filter((result) =>
    result.candidateA.contributions.some(
      (contribution) =>
        contribution.feature === "domainDiversity01" &&
        contribution.normalized01 === 1,
    ),
  );
  return {
    generatedAt: new Date().toISOString(),
    sourceReport: reportPath,
    rootUrlShare01Zero: {
      count: zeroRoot.length,
      total,
      display: `${zeroRoot.length} / ${total}`,
      nonSaturatedKeywordIds: nonSaturated,
    },
    domainDiversity01Saturated: {
      count: saturatedDiversity.length,
      total,
      display: `${saturatedDiversity.length} / ${total}`,
    },
    serpFeatureProvenance: {
      observedSerpFeatureDetectionStatus:
        "not_detected_in_serper_search_payload_unverified",
      explanation:
        "parseSerperFeatures inspects a limited set of Serper /search keys with deviceParamSent: false, and the raw JSON was not archived. A false feature flag therefore cannot be claimed as verified absence of Google ads or SERP features.",
    },
    candidateAVsTitleBaseline: {
      spearmanRho: report.candidateAVsTitleBaseline.spearmanRho,
      framing: "model_to_model_rank_agreement_only_not_accuracy",
      note: "This is rank agreement between Candidate A and the title-only baseline on the 20-keyword sample; it is not accuracy against human judgment.",
    },
    engineCState: {
      status: report.engineCState.status,
      activationAllowed: report.engineCState.activationAllowed,
      numericKd: report.engineCState.numericKd,
    },
  };
}

function assertNoLeakage(
  book: Record<string, string[][]>,
  report: Report,
  items: readonly PacketItem[],
): void {
  const forbiddenIds = items.map((item) => item.keywordId);
  const forbiddenWords = [
    "candidate a",
    "candidate_a",
    "candidatea",
    "title baseline",
    "titlebaseline",
    "title_baseline",
    "mangools",
    "seranking",
    "se ranking",
  ];
  const scoreStrings = new Set<string>();
  for (const result of report.keywordResults) {
    for (const score of [
      result.candidateA.score,
      result.baselineTitleRelevance.score,
    ]) {
      if (
        score !== null &&
        Number.isFinite(score) &&
        String(score).includes(".")
      )
        scoreStrings.add(String(score));
    }
  }
  for (const sheetName of [
    "Keyword Ratings",
    "SERP & Page Evidence",
    "Pairwise Comparisons",
  ]) {
    for (const row of book[sheetName] ?? []) {
      for (const cell of row) {
        if (!cell) continue;
        if (/sta-\d{2}/i.test(cell))
          throw new Error(`Leakage: keyword id pattern in ${sheetName}`);
        for (const id of forbiddenIds)
          if (cell.includes(id))
            throw new Error(`Leakage: ${id} in ${sheetName}`);
        const lower = cell.toLowerCase();
        for (const word of forbiddenWords)
          if (lower.includes(word))
            throw new Error(`Leakage: "${word}" in ${sheetName}`);
        if (scoreStrings.has(cell.trim()))
          throw new Error(
            `Leakage: numeric model score ${cell.trim()} in ${sheetName}`,
          );
      }
    }
  }
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const packets = JSON.parse(
    readFileSync(options.packets, "utf8"),
  ) as ReviewPackets;
  const report = JSON.parse(readFileSync(options.report, "utf8")) as Report;
  if (packets.items.length !== 20)
    throw new Error(
      `Expected 20 blinded review items, received ${packets.items.length}`,
    );
  const anon = new Map<string, string>();
  for (const item of packets.items)
    anon.set(item.keywordId, anonymousKeywordId(item.keywordId));
  if (new Set(anon.values()).size !== 20)
    throw new Error("Anonymous keyword IDs are not unique");

  const reviewer1Order = shuffle(
    packets.items,
    makeRng(seedFrom("stage-a-reviewer-1-order")),
  );
  let reviewer2Order = shuffle(
    packets.items,
    makeRng(seedFrom("stage-a-reviewer-2-order")),
  );
  if (sameOrder(reviewer1Order, reviewer2Order))
    reviewer2Order = shuffle(
      packets.items,
      makeRng(seedFrom("stage-a-reviewer-2-order-retry")),
    );
  if (sameOrder(reviewer1Order, reviewer2Order))
    throw new Error("Reviewer keyword orders are not distinct permutations");

  const basePairs = buildBasePairs(packets.items);
  if (basePairs.length !== 10)
    throw new Error(`Expected 10 balanced pairs, received ${basePairs.length}`);
  const pairs1 = presentPairs(basePairs, 1);
  const pairs2 = presentPairs(basePairs, 2);
  const file1 = path.join(
    options.outDir,
    "stage-a-blinded-review-reviewer-1.xlsx",
  );
  const file2 = path.join(
    options.outDir,
    "stage-a-blinded-review-reviewer-2.xlsx",
  );

  writeXlsxFile(file1, [
    buildInstructionsSheet(1, packets),
    buildRatingsSheet(reviewer1Order, anon),
    buildEvidenceSheet(reviewer1Order, anon),
    buildPairwiseSheet(pairs1, anon),
  ]);
  writeXlsxFile(file2, [
    buildInstructionsSheet(2, packets),
    buildRatingsSheet(reviewer2Order, anon),
    buildEvidenceSheet(reviewer2Order, anon),
    buildPairwiseSheet(pairs2, anon),
  ]);

  const book1 = readXlsxFile(file1);
  const book2 = readXlsxFile(file2);
  assertNoLeakage(book1, report, packets.items);
  assertNoLeakage(book2, report, packets.items);

  const workbookSha256: Manifest["workbookSha256"] = {
    reviewer1: {
      file: path.basename(file1),
      sha256: createHash("sha256").update(readFileSync(file1)).digest("hex"),
    },
    reviewer2: {
      file: path.basename(file2),
      sha256: createHash("sha256").update(readFileSync(file2)).digest("hex"),
    },
  };
  const manifest = buildManifest({
    packets,
    reviewer1Order,
    reviewer2Order,
    pairs1,
    pairs2,
    anon,
    workbookSha256,
  });
  const manifestPath = path.join(
    options.outDir,
    "stage-a-workbook-manifest.json",
  );
  const correctionsPath = path.join(
    options.outDir,
    "stage-a-report-corrections.json",
  );
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(
    correctionsPath,
    `${JSON.stringify(buildCorrections(report, options.report), null, 2)}\n`,
  );

  console.log(
    JSON.stringify(
      {
        status: "workbooks_exported",
        files: {
          reviewer1: file1,
          reviewer2: file2,
          manifest: manifestPath,
          corrections: correctionsPath,
        },
        workbookSha256,
        reviewerOrdersDistinct: true,
        leakageCheck: "passed",
      },
      null,
      2,
    ),
  );
}

main();
