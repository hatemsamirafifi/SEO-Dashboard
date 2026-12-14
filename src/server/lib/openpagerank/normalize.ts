/**
 * Public Suffix List (`tldts`) domain/hostname normalization and deduplication
 * matching Keywords Everywhere Open Page Rank bulk metering rules:
 * - Bare domains, hostnames, and URLs are parsed cleanly.
 * - `www.example.com` collapses to `example.com` (not treated as separate host).
 * - Non-`www` subdomains (`blog.example.com`) keep `normalizedHost` alongside
 *   `registeredDomain`, enabling `hosts[]` metric matching without inflating
 *   same-request registered-domain quota estimates.
 */
import { parse as parsePsl } from "tldts";

export type NormalizedOpenPageRankTarget = {
  requestedInput: string;
  valid: boolean;
  invalidReason: string | null;
  normalizedHost: string | null;
  registeredDomain: string | null;
  isSubdomain: boolean;
  /** Canonical string sent in `/v1/domains/bulk` (`registeredDomain` or subdomain `normalizedHost`). */
  queryTarget: string | null;
};

export function normalizeOpenPageRankTarget(
  rawInput: string,
): NormalizedOpenPageRankTarget {
  const requestedInput = rawInput.trim();
  if (!requestedInput) {
    return {
      requestedInput: rawInput,
      valid: false,
      invalidReason: "empty_input",
      normalizedHost: null,
      registeredDomain: null,
      isSubdomain: false,
      queryTarget: null,
    };
  }

  let candidate = requestedInput;
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(candidate)) {
    try {
      const url = new URL(candidate);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        return {
          requestedInput,
          valid: false,
          invalidReason: "unsupported_scheme",
          normalizedHost: null,
          registeredDomain: null,
          isSubdomain: false,
          queryTarget: null,
        };
      }
      candidate = url.hostname;
    } catch {
      return {
        requestedInput,
        valid: false,
        invalidReason: "malformed_url",
        normalizedHost: null,
        registeredDomain: null,
        isSubdomain: false,
        queryTarget: null,
      };
    }
  } else {
    candidate = candidate.split("/")[0]?.split("?")[0]?.split("#")[0] ?? "";
    candidate = candidate.replace(/:\d+$/u, "");
  }

  const parsed = parsePsl(candidate.toLowerCase().replace(/\.+$/u, ""), {
    allowPrivateDomains: false,
  });

  if (parsed.isIp || !parsed.hostname || !parsed.domain || !parsed.isIcann) {
    return {
      requestedInput,
      valid: false,
      invalidReason: parsed.isIp
        ? "ip_address_unsupported"
        : "unregistered_or_invalid_domain",
      normalizedHost: parsed.hostname ?? null,
      registeredDomain: parsed.domain ?? null,
      isSubdomain: false,
      queryTarget: null,
    };
  }

  const rawHost = parsed.hostname.toLowerCase();
  const registeredDomain = parsed.domain.toLowerCase();
  const strippedWwwHost = rawHost.startsWith("www.")
    ? rawHost.slice(4)
    : rawHost;
  const isSubdomain =
    strippedWwwHost.length > 0 && strippedWwwHost !== registeredDomain;
  const normalizedHost = isSubdomain ? strippedWwwHost : registeredDomain;

  return {
    requestedInput,
    valid: true,
    invalidReason: null,
    normalizedHost,
    registeredDomain,
    isSubdomain,
    queryTarget: normalizedHost,
  };
}

export type OpenPageRankBatchPlan = {
  normalizedTargets: NormalizedOpenPageRankTarget[];
  /** Unique inputs to send in `POST /v1/domains/bulk` (max 100 hostnames/domains). */
  queryTargets: string[];
  uniqueRegisteredDomains: string[];
  uniqueSubdomainHosts: string[];
  invalidInputs: string[];
  /**
   * Estimated monthly domain credits consumed by ONE bulk request with these
   * targets: per OPR docs, each unique registered domain counts once per
   * request, and subdomain hosts of a queried root do not add extra charges in
   * the same request. Repeated domains in SEPARATE requests may consume quota.
   */
  estimatedDomainQuotaUnits: number;
};

export function planOpenPageRankBulkTargets(
  rawInputs: readonly string[],
): OpenPageRankBatchPlan {
  const normalizedTargets = rawInputs.map((input) =>
    normalizeOpenPageRankTarget(input),
  );
  const queryTargetSet = new Set<string>();
  const registeredDomainSet = new Set<string>();
  const subdomainHostSet = new Set<string>();
  const invalidInputs: string[] = [];

  for (const target of normalizedTargets) {
    if (!target.valid || !target.queryTarget || !target.registeredDomain) {
      if (target.requestedInput.trim().length > 0) {
        invalidInputs.push(target.requestedInput.trim());
      }
      continue;
    }
    queryTargetSet.add(target.queryTarget);
    registeredDomainSet.add(target.registeredDomain);
    if (target.isSubdomain && target.normalizedHost) {
      subdomainHostSet.add(target.normalizedHost);
    }
  }

  return {
    normalizedTargets,
    queryTargets: [...queryTargetSet],
    uniqueRegisteredDomains: [...registeredDomainSet],
    uniqueSubdomainHosts: [...subdomainHostSet],
    invalidInputs,
    estimatedDomainQuotaUnits: registeredDomainSet.size,
  };
}
