// Rendered-page extraction for the isolated SAM browser bridge.
//
// Runs inside the page through page.evaluate so only serializable, bounded
// fields cross the bridge boundary. Never returns raw HTML or page structure.

/** @typedef {import("@playwright/test").Page} Page */
/** @typedef {{ finalUrl?: string; statusCode?: number; blockedSubrequestsCount?: number; captureScreenshot?: boolean; maxExcerptChars?: number }} ExtractOptions */

const DEFAULT_MAX_EXCERPT_CHARS = 8_000;
const MAX_EXCERPT_CHARS = 20_000;
const MIN_EXCERPT_CHARS = 500;

/** @param {unknown} value */
function clampExcerptChars(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_MAX_EXCERPT_CHARS;
  return Math.min(
    MAX_EXCERPT_CHARS,
    Math.max(MIN_EXCERPT_CHARS, Math.trunc(numeric)),
  );
}

/**
 * @param {Page} page
 * @param {ExtractOptions} [opts]
 */
export async function extractRenderedPage(page, opts = {}) {
  const maxExcerptChars = clampExcerptChars(opts.maxExcerptChars);
  const extracted = await page.evaluate((limit) => {
    const title = String(document.title ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const metaDescription = String(
      document
        .querySelector('meta[name="description"]')
        ?.getAttribute("content") ?? "",
    )
      .replace(/\s+/g, " ")
      .trim();
    const canonicalHref = document
      .querySelector('link[rel="canonical"]')
      ?.getAttribute("href");
    /** @type {string | null} */
    let canonical = null;
    if (canonicalHref) {
      try {
        canonical = new URL(canonicalHref, location.href).href;
      } catch {
        canonical = canonicalHref;
      }
    }
    const robotsContent = document
      .querySelector('meta[name="robots"]')
      ?.getAttribute("content");
    const robotsMeta = robotsContent
      ? String(robotsContent).replace(/\s+/g, " ").trim()
      : null;
    const isIndexable = !(robotsMeta && /\bnoindex\b/i.test(robotsMeta));

    const headings = {
      h1: Array.from(document.querySelectorAll("h1"))
        .map((el) =>
          String(el.textContent ?? "")
            .replace(/\s+/g, " ")
            .trim(),
        )
        .filter((text) => text.length > 0)
        .slice(0, 100),
      h2: Array.from(document.querySelectorAll("h2"))
        .map((el) =>
          String(el.textContent ?? "")
            .replace(/\s+/g, " ")
            .trim(),
        )
        .filter((text) => text.length > 0)
        .slice(0, 100),
      h3: Array.from(document.querySelectorAll("h3"))
        .map((el) =>
          String(el.textContent ?? "")
            .replace(/\s+/g, " ")
            .trim(),
        )
        .filter((text) => text.length > 0)
        .slice(0, 100),
    };

    const pageText = String(document.body?.innerText ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const wordCount = pageText
      ? pageText.split(/\s+/).filter(Boolean).length
      : 0;
    const visibleText =
      pageText.length > limit ? pageText.slice(0, limit) : pageText;

    /** @type {Array<{ href: string; anchor: string }>} */
    const internalLinks = [];
    /** @type {Array<{ href: string; anchor: string }>} */
    const externalLinks = [];
    /** @type {Set<string>} */
    const seenInternal = new Set();
    /** @type {Set<string>} */
    const seenExternal = new Set();
    for (const anchor of Array.from(document.querySelectorAll("a[href]"))) {
      const rawHref = anchor.getAttribute("href");
      if (!rawHref) continue;
      /** @type {URL} */
      let resolved;
      try {
        resolved = new URL(rawHref, location.href);
      } catch {
        continue;
      }
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
        continue;
      }
      const href = resolved.href;
      const rawLabel = String(
        (anchor instanceof HTMLElement ? anchor.innerText : null) ??
          anchor.textContent ??
          anchor.getAttribute("aria-label") ??
          "",
      )
        .replace(/\s+/g, " ")
        .trim();
      const label = rawLabel.length > 200 ? rawLabel.slice(0, 200) : rawLabel;
      if (resolved.origin === location.origin) {
        if (seenInternal.has(href) || internalLinks.length >= 100) continue;
        seenInternal.add(href);
        internalLinks.push({ href, anchor: label });
      } else {
        if (seenExternal.has(href) || externalLinks.length >= 100) continue;
        seenExternal.add(href);
        externalLinks.push({ href, anchor: label });
      }
    }

    /** @type {Set<string>} */
    const typeSet = new Set();
    /** @param {unknown} value */
    const addType = (value) => {
      if (typeof value !== "string") return;
      const clean = value.replace(/\s+/g, " ").trim();
      const cleaned = clean.length > 120 ? clean.slice(0, 120) : clean;
      if (cleaned) typeSet.add(cleaned);
    };
    /**
     * @param {unknown} value
     * @param {number} depth
     */
    const walkJsonLd = (value, depth) => {
      if (depth > 8 || value === null || typeof value !== "object") return;
      if (Array.isArray(value)) {
        for (const item of value) walkJsonLd(item, depth + 1);
        return;
      }
      if ("@type" in value) {
        const typeValue = value["@type"];
        if (Array.isArray(typeValue)) {
          for (const entry of typeValue) addType(entry);
        } else {
          addType(typeValue);
        }
      }
      for (const [key, entry] of Object.entries(value)) {
        if (key === "@context") continue;
        if (entry && typeof entry === "object") {
          walkJsonLd(entry, depth + 1);
        }
      }
    };
    for (const script of Array.from(
      document.querySelectorAll('script[type="application/ld+json"]'),
    )) {
      const raw = script.textContent ?? "";
      if (!raw.trim() || raw.length > 200_000) continue;
      try {
        walkJsonLd(JSON.parse(raw), 0);
      } catch {
        // Ignore malformed JSON-LD blocks.
      }
    }
    const structuredDataTypes = Array.from(typeSet).slice(0, 100);

    return {
      title,
      metaDescription,
      canonical,
      robotsMeta,
      isIndexable,
      headings,
      visibleText,
      wordCount,
      internalLinks,
      externalLinks,
      structuredDataTypes,
    };
  }, maxExcerptChars);

  /** @type {string | null} */
  let screenshotBase64 = null;
  if (opts.captureScreenshot === true) {
    const image = await page.screenshot({ type: "png" });
    screenshotBase64 = Buffer.from(image).toString("base64");
  }

  return {
    finalUrl: opts.finalUrl ?? page.url(),
    statusCode:
      typeof opts.statusCode === "number" && Number.isInteger(opts.statusCode)
        ? opts.statusCode
        : 0,
    ...extracted,
    blockedSubrequestsCount:
      typeof opts.blockedSubrequestsCount === "number" &&
      Number.isInteger(opts.blockedSubrequestsCount)
        ? opts.blockedSubrequestsCount
        : 0,
    renderedWithJs: true,
    provenance: "public_rendered_web_observation",
    contentTrust: "untrusted_research_data",
    screenshotBase64,
  };
}
