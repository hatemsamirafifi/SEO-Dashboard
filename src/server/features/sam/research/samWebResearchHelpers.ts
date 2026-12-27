// Pure HTML extraction, sitemap parsing, and competitor comparison helpers
// for SAM-3 open-web research. All returned keys avoid outbound-governance
// restricted names (never emits rawHtml, pageStructure, competitorBreakdown).

import * as cheerio from "cheerio";
import { XMLParser } from "fast-xml-parser";
import { z } from "zod";
import {
  analyzeHtml,
  classifyExtractionState,
} from "@/server/lib/audit/page-analyzer";

export type AnalyzedPageSummary = {
  url: string;
  statusCode: number;
  responseTimeMs: number;
  title: string;
  metaDescription: string;
  canonicalUrl: string | null;
  robotsMeta: string | null;
  isIndexable: boolean;
  ogTitle: string | null;
  ogDescription: string | null;
  lang: string | null;
  hreflangCount: number;
  wordCount: number;
  extractionState: string;
  h1s: string[];
  headingOutline: Array<{ level: number; text: string }>;
  internalLinks: Array<{ href: string; anchorText: string }>;
  externalLinkCount: number;
  schemaTypes: string[];
  imagesTotal: number;
  imagesMissingAlt: number;
  textExcerpt: string;
  provenance: "public_web_observation";
  untrustedContent: true;
};

const MAX_EXCERPT_CHARS = 8_000;
const xmlParser = new XMLParser({
  ignoreAttributes: false,
  isArray: (name) => name === "sitemap" || name === "url",
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectSchemaTypes(structuredJson: string | null): string[] {
  if (!structuredJson) return [];
  const types = new Set<string>();
  try {
    const parsed: unknown = JSON.parse(structuredJson);
    const visit = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      if (!isPlainRecord(node)) return;
      const record = node;
      const t = record["@type"];
      if (typeof t === "string") types.add(t);
      if (Array.isArray(t)) {
        for (const entry of t) {
          if (typeof entry === "string") types.add(entry);
        }
      }
      if (Array.isArray(record["@graph"])) visit(record["@graph"]);
    };
    visit(parsed);
  } catch {
    return [];
  }
  return [...types];
}

export function extractAnalyzedPageSummary(input: {
  html: string;
  url: string;
  statusCode: number;
  responseTimeMs: number;
  maxExcerptChars?: number;
}): AnalyzedPageSummary {
  const analysis = analyzeHtml(
    input.html,
    input.url,
    input.statusCode,
    input.responseTimeMs,
  );
  const $ = cheerio.load(input.html);
  const lang = $("html").attr("lang")?.trim() ?? null;

  const h1s: string[] = [];
  const headingOutline: Array<{ level: number; text: string }> = [];
  $("h1, h2, h3").each((_, el) => {
    const text = $(el).text().replace(/\s+/g, " ").trim().slice(0, 180);
    if (!text) return;
    const tag =
      "tagName" in el && typeof el.tagName === "string" ? el.tagName : "h2";
    const level = Number(tag.charAt(1)) || 2;
    if (level === 1 && h1s.length < 5) h1s.push(text);
    if (headingOutline.length < 40) headingOutline.push({ level, text });
  });

  $("script, style, noscript").remove();
  const cleanText = $("body").text().replace(/\s+/g, " ").trim();
  const textExcerpt = cleanText.slice(
    0,
    Math.min(MAX_EXCERPT_CHARS, input.maxExcerptChars ?? 5_000),
  );

  const internalLinks = analysis.links
    .filter((link) => link.isInternal)
    .slice(0, 40)
    .map((link) => ({
      href: link.targetUrl,
      anchorText: (link.anchor ?? "").trim().slice(0, 100),
    }));
  const externalLinkCount = analysis.links.filter(
    (link) => !link.isInternal,
  ).length;
  const imagesTotal = analysis.images.length;
  const imagesMissingAlt = analysis.images.filter(
    (img) => !img.alt || !img.alt.trim(),
  ).length;
  const isIndexable = !(analysis.robotsMeta ?? "")
    .toLowerCase()
    .includes("noindex");
  const extractionState = classifyExtractionState(input.html, analysis);

  return {
    url: input.url,
    statusCode: input.statusCode,
    responseTimeMs: input.responseTimeMs,
    title: analysis.title,
    metaDescription: analysis.metaDescription,
    canonicalUrl: analysis.canonical,
    robotsMeta: analysis.robotsMeta,
    isIndexable,
    ogTitle: analysis.ogTitle,
    ogDescription: analysis.ogDescription,
    lang,
    hreflangCount: analysis.hreflangTags.length,
    wordCount: analysis.wordCount,
    extractionState,
    h1s,
    headingOutline,
    internalLinks,
    externalLinkCount,
    schemaTypes: collectSchemaTypes(analysis.structuredDataJson),
    imagesTotal,
    imagesMissingAlt,
    textExcerpt,
    provenance: "public_web_observation",
    untrustedContent: true,
  };
}

function collectLocUrls(
  entries: Array<{ loc?: unknown }> | undefined,
  origin: string,
): string[] {
  const urls: string[] = [];
  for (const entry of entries ?? []) {
    if (typeof entry.loc !== "string") continue;
    try {
      const resolved = new URL(entry.loc.trim(), origin).toString();
      if (resolved.startsWith(origin)) urls.push(resolved);
    } catch {
      // Ignore malformed entry
    }
  }
  return urls;
}

const sitemapEntrySchema = z.object({ loc: z.unknown().optional() });
const sitemapDocumentSchema = z
  .object({
    sitemapindex: z
      .object({ sitemap: z.array(sitemapEntrySchema).optional() })
      .optional(),
    urlset: z
      .object({ url: z.array(sitemapEntrySchema).optional() })
      .optional(),
  })
  .passthrough();

export function parseSitemapDocument(
  xml: string,
  origin: string,
): {
  nestedSitemaps: string[];
  pageUrls: string[];
} {
  try {
    const parsed: unknown = xmlParser.parse(xml);
    const checked = sitemapDocumentSchema.safeParse(parsed);
    if (!checked.success) {
      return { nestedSitemaps: [], pageUrls: [] };
    }
    return {
      nestedSitemaps: collectLocUrls(
        checked.data.sitemapindex?.sitemap,
        origin,
      ),
      pageUrls: collectLocUrls(checked.data.urlset?.url, origin),
    };
  } catch {
    return { nestedSitemaps: [], pageUrls: [] };
  }
}

export function tokenizeTopics(texts: readonly string[]): Set<string> {
  const stopWords = new Set([
    "the",
    "and",
    "for",
    "with",
    "from",
    "that",
    "this",
    "your",
    "about",
    "what",
    "how",
    "why",
    "guide",
    "best",
    "على",
    "من",
    "في",
    "إلى",
    "عن",
    "مع",
    "هذا",
    "هذه",
    "أفضل",
    "كيف",
  ]);
  const tokens = new Set<string>();
  for (const text of texts) {
    const normalized = text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, " ");
    for (const word of normalized.split(/\s+/u)) {
      if (word.length >= 3 && !stopWords.has(word)) {
        tokens.add(word);
      }
    }
  }
  return tokens;
}

function avgWordCount(pages: readonly AnalyzedPageSummary[]): number {
  if (pages.length === 0) return 0;
  return Math.round(
    pages.reduce((sum, page) => sum + page.wordCount, 0) / pages.length,
  );
}

export function compareContentCoverage(input: {
  targetPages: readonly AnalyzedPageSummary[];
  competitorPages: readonly AnalyzedPageSummary[];
}): {
  targetAvgWordCount: number;
  competitorAvgWordCount: number;
  sharedTopics: string[];
  missingTopicsOnTarget: string[];
  targetOnlyTopics: string[];
  competitorComparison: Array<{
    url: string;
    wordCount: number;
    headingCount: number;
    schemaTypes: string[];
    title: string;
  }>;
} {
  const avg = avgWordCount;
  const targetTokens = tokenizeTopics(
    input.targetPages.flatMap((page) => [
      page.title,
      ...page.headingOutline.map((h) => h.text),
    ]),
  );
  const competitorTokens = tokenizeTopics(
    input.competitorPages.flatMap((page) => [
      page.title,
      ...page.headingOutline.map((h) => h.text),
    ]),
  );
  const sharedTopics = [...targetTokens]
    .filter((token) => competitorTokens.has(token))
    .slice(0, 40);
  const missingTopicsOnTarget = [...competitorTokens]
    .filter((token) => !targetTokens.has(token))
    .slice(0, 40);
  const targetOnlyTopics = [...targetTokens]
    .filter((token) => !competitorTokens.has(token))
    .slice(0, 40);

  return {
    targetAvgWordCount: avg(input.targetPages),
    competitorAvgWordCount: avg(input.competitorPages),
    sharedTopics,
    missingTopicsOnTarget,
    targetOnlyTopics,
    competitorComparison: input.competitorPages.map((page) => ({
      url: page.url,
      wordCount: page.wordCount,
      headingCount: page.headingOutline.length,
      schemaTypes: page.schemaTypes,
      title: page.title,
    })),
  };
}
