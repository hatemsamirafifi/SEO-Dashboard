/**
 * Conservative shared URL evidence normalizer (Section 10).
 *
 * Rules:
 * - Normalizes hostname case and default ports (:80 for http, :443 for https)
 * - Treats root URLs with or without trailing slash as equivalent
 * - Keeps distinct schemes (http vs https), subdomains, non-root paths, and query strings separate
 * - Preserves missing/empty/malformed URLs cleanly as invalid (never fabricates URLs)
 * - Strips invisible BiDi / zero-width formatting characters from the parse
 *   candidate so copy-pasted Arabic/RTL URLs parse cleanly, while `rawUrl` and
 *   `exactReturnedUrl` keep the trimmed raw input verbatim
 * - Separates exact URL identity from host and conservative root domain
 * - Classifies URL kind so host-root URLs are never mistaken for specific
 *   product-page authority evidence (Phase 2C Part 2)
 */

/** Kind of the observed SERP URL (never fabricated from any other field). */
export type SerpUrlKind =
  | "root_url"
  | "specific_page_url"
  | "missing_or_invalid";

export type NormalizedUrlEvidence = {
  rawUrl: string;
  valid: boolean;
  canonicalUrl: string | null;
  scheme: "http" | "https" | null;
  hostname: string | null;
  rootDomain: string | null;
  pathname: string | null;
  search: string | null;
  isRootUrl: boolean;
  invalidReason: string | null;
  /** Trimmed verbatim input URL when non-empty, else null. Never fabricated. */
  exactReturnedUrl: string | null;
  /**
   * `root_url` when the URL is valid and points to the host root without a
   * query string; `specific_page_url` when valid and not (a root with any
   * query string is still a specific returned location); `missing_or_invalid`
   * for empty or malformed input.
   */
  urlKind: SerpUrlKind;
};

const MULTI_LABEL_TLDS = new Set([
  "co.uk",
  "org.uk",
  "gov.uk",
  "ac.uk",
  "com.eg",
  "net.eg",
  "org.eg",
  "edu.eg",
  "gov.eg",
  "com.sa",
  "net.sa",
  "org.sa",
  "edu.sa",
  "gov.sa",
  "co.ae",
  "com.ae",
  "com.au",
  "co.jp",
]);

/**
 * Conservative root-domain extraction handling common country second-level domains
 * (e.g. `yellowpages.com.eg`, `ar.reformsports.com` -> `reformsports.com`).
 */
export function extractConservativeRootDomain(hostname: string): string {
  const clean = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!clean) return "";
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_LABEL_TLDS.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

function invalidNormalizedUrlEvidence(
  rawUrl: string,
  invalidReason: string | null,
): NormalizedUrlEvidence {
  return {
    rawUrl,
    valid: false,
    canonicalUrl: null,
    scheme: null,
    hostname: null,
    rootDomain: null,
    pathname: null,
    search: null,
    isRootUrl: false,
    invalidReason,
    exactReturnedUrl: rawUrl.length > 0 ? rawUrl : null,
    urlKind: "missing_or_invalid",
  };
}

export function normalizeUrlEvidenceKey(
  rawUrl: string | null | undefined,
): NormalizedUrlEvidence {
  const raw = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!raw) {
    return invalidNormalizedUrlEvidence(raw, "missing_url");
  }

  // Invisible BiDi / zero-width formatting characters (common in copy-pasted
  // Arabic/RTL URLs) make `new URL(...)` throw. Strip them from the parse
  // candidate only; `raw`/`exactReturnedUrl` above keep the trimmed input
  // verbatim so provenance is never rewritten.
  const candidate = raw.replace(/[\u200B-\u200F\uFEFF]/gu, "");
  if (!candidate) {
    return invalidNormalizedUrlEvidence(raw, "missing_url");
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return invalidNormalizedUrlEvidence(raw, "malformed_url");
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    return invalidNormalizedUrlEvidence(raw, `unsupported_scheme:${protocol}`);
  }

  const scheme: "http" | "https" = protocol === "https:" ? "https" : "http";
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || (!hostname.includes(".") && hostname !== "localhost")) {
    return {
      rawUrl: raw,
      valid: false,
      canonicalUrl: null,
      scheme,
      hostname: hostname || null,
      rootDomain: null,
      pathname: null,
      search: null,
      isRootUrl: false,
      invalidReason: "invalid_hostname",
      exactReturnedUrl: raw,
      urlKind: "missing_or_invalid",
    };
  }

  let portPart = "";
  if (
    parsed.port &&
    !(
      (scheme === "http" && parsed.port === "80") ||
      (scheme === "https" && parsed.port === "443")
    )
  ) {
    portPart = `:${parsed.port}`;
  }

  // Trailing-slash equivalence strictly on root URLs without breaking distinct sub-paths.
  const isRootUrl = parsed.pathname === "" || parsed.pathname === "/";
  const pathname = isRootUrl ? "/" : parsed.pathname;
  const search = parsed.search || "";
  const canonicalUrl = `${scheme}://${hostname}${portPart}${pathname}${search}`;

  return {
    rawUrl: raw,
    valid: true,
    canonicalUrl,
    scheme,
    hostname,
    rootDomain: extractConservativeRootDomain(hostname),
    pathname,
    search,
    isRootUrl,
    invalidReason: null,
    exactReturnedUrl: raw,
    urlKind: isRootUrl && !search ? "root_url" : "specific_page_url",
  };
}
