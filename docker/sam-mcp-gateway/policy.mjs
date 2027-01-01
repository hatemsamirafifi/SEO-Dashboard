export {
  filterForwardRequestHeaders,
  filterForwardResponseHeaders,
  logGatewayEvent,
  redactForLog,
  validateCustomHeaderName,
} from "./headers.mjs";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "open-seo-dev",
  "openseo-dev-app",
  "openseo-scheduler",
  "searxng",
  "sam-searxng",
  "sam-browser-bridge",
  "sam-mcp-gateway",
]);
const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
];
/**
 * @typedef {Array<string | { address?: string; family?: number }>} DnsLookupRecords
 * @typedef {(hostname: string, options: { all: true; verbatim: true }) => Promise<DnsLookupRecords>} DnsLookupFn
 * @typedef {{
 *   expectedOrigin?: string | null;
 *   allowInsecureHttpForTests?: boolean;
 *   testPinnedLoopbackAddresses?: Iterable<string>;
 *   lookup?: DnsLookupFn;
 * }} ResolveTargetOptions
 * @typedef {{ ok: false; code: "INVALID_ENDPOINT" | "EGRESS_BLOCKED"; reason: string }} TargetValidationError
 * @typedef {{ ok: true; url: URL } | TargetValidationError} UrlValidationResult
 * @typedef {{ ok: true; url: URL; pinnedAddress: string; pinnedFamily: 4 | 6 } | TargetValidationError} ResolvedTargetResult
 */

/**
 * @param {unknown} hostname
 * @returns {string}
 */
export function normalizeHostname(hostname) {
  let host = (typeof hostname === "string" ? hostname : "")
    .trim()
    .toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host.includes("%")) host = host.slice(0, host.indexOf("%"));
  while (host.endsWith(".")) host = host.slice(0, -1);
  return host;
}
/**
 * @param {unknown} address
 * @returns {number[] | null}
 */
export function parseIpv4(address) {
  const parts = (typeof address === "string" ? address : "").split(".");
  if (parts.length !== 4) return null;
  /** @type {number[]} */
  const octets = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const v = Number(part);
    if (!Number.isInteger(v) || v < 0 || v > 255) return null;
    octets.push(v);
  }
  return octets;
}
/**
 * @param {number[]} octets
 * @returns {boolean}
 */
export function isBlockedIpv4Octets(octets) {
  if (!Array.isArray(octets) || octets.length !== 4) return true;
  const [a, b, c] = octets;
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}
/**
 * @param {unknown} address
 * @returns {number[] | null}
 */
export function parseIpv6Groups(address) {
  let input = normalizeHostname(address);
  if (!input.includes(":")) return null;
  /** @type {[number, number] | null} */
  let embeddedIpv4 = null;
  const lastColon = input.lastIndexOf(":");
  const tail = input.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = parseIpv4(tail);
    if (!octets) return null;
    embeddedIpv4 = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
    input = `${input.slice(0, lastColon + 1)}0:0`;
  }
  const halves = input.split("::");
  if (halves.length > 2) return null;
  /** @type {number[]} */
  let groups;
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves[1] ? halves[1].split(":") : [];
    for (const g of [...left, ...right]) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    }
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [
      ...left.map((g) => Number.parseInt(g, 16)),
      ...Array.from({ length: missing }, () => 0),
      ...right.map((g) => Number.parseInt(g, 16)),
    ];
  } else {
    const parts = input.split(":");
    if (parts.length !== 8) return null;
    for (const g of parts) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    }
    groups = parts.map((g) => Number.parseInt(g, 16));
  }
  if (embeddedIpv4) {
    groups[6] = embeddedIpv4[0];
    groups[7] = embeddedIpv4[1];
  }
  return groups;
}
/**
 * @param {number[]} groups
 * @returns {boolean}
 */
export function isBlockedIpv6Groups(groups) {
  if (!Array.isArray(groups) || groups.length !== 8) return true;
  const [first, second, third] = groups;
  const lead5Zero =
    first === 0 &&
    second === 0 &&
    third === 0 &&
    groups[3] === 0 &&
    groups[4] === 0;
  if (lead5Zero && groups[5] === 0 && groups[6] === 0 && groups[7] <= 1) {
    return true;
  }
  if (lead5Zero && groups[5] === 0xffff) {
    return isBlockedIpv4Octets([
      (groups[6] >> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >> 8) & 0xff,
      groups[7] & 0xff,
    ]);
  }
  return (
    (lead5Zero && groups[5] === 0) ||
    (first === 0x0064 &&
      second === 0xff9b &&
      ((third === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) ||
        third === 0x0001)) ||
    first === 0x2002 ||
    (first === 0x2001 && (second === 0x0000 || second === 0x0db8)) ||
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80 ||
    (first & 0xffc0) === 0xfec0 ||
    (first & 0xff00) === 0xff00
  );
}
/**
 * @param {unknown} address
 * @returns {boolean}
 */
export function isBlockedAddress(address) {
  const host = normalizeHostname(address);
  if (!host) return true;
  const ipv4 = parseIpv4(host);
  if (ipv4) return isBlockedIpv4Octets(ipv4);
  const ipv6 = parseIpv6Groups(host);
  if (ipv6) return isBlockedIpv6Groups(ipv6);
  return true;
}
/**
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isBlockedHostname(hostname) {
  const host = normalizeHostname(hostname);
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (
    BLOCKED_HOST_SUFFIXES.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix),
    )
  ) {
    return true;
  }
  const isIp = host.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
  if (!isIp && !host.includes(".")) return true;
  return false;
}
/**
 * @param {unknown} targetUrl
 * @param {string | null | undefined} expectedOrigin
 * @param {ResolveTargetOptions} [options]
 * @returns {Promise<UrlValidationResult>}
 */
export async function validateTargetUrl(
  targetUrl,
  expectedOrigin,
  options = {},
) {
  const allowInsecure = options.allowInsecureHttpForTests === true;
  if (typeof targetUrl !== "string") {
    return { ok: false, code: "INVALID_ENDPOINT", reason: "empty" };
  }
  const raw = targetUrl.trim();
  if (
    !raw ||
    Array.from(raw).some(
      (ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127,
    )
  ) {
    return { ok: false, code: "INVALID_ENDPOINT", reason: "empty" };
  }
  if (!/^https?:\/\//i.test(raw)) {
    return { ok: false, code: "INVALID_ENDPOINT", reason: "bad_scheme" };
  }
  const authority = /^https?:\/\/([^/?#]+)/i.exec(raw)?.[1] ?? "";
  if (
    !authority ||
    authority.includes("@") ||
    authority.includes("%") ||
    /[\\\s]/.test(authority)
  ) {
    return { ok: false, code: "INVALID_ENDPOINT", reason: "bad_authority" };
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, code: "INVALID_ENDPOINT", reason: "bad_url" };
  }
  if (
    url.protocol !== "https:" &&
    !(allowInsecure && url.protocol === "http:")
  ) {
    return { ok: false, code: "INVALID_ENDPOINT", reason: "bad_scheme" };
  }
  if (url.username || url.password) {
    return {
      ok: false,
      code: "INVALID_ENDPOINT",
      reason: "embedded_credentials",
    };
  }
  if (expectedOrigin && expectedOrigin !== url.origin) {
    return { ok: false, code: "INVALID_ENDPOINT", reason: "origin_mismatch" };
  }
  const host = normalizeHostname(url.hostname);
  if (isBlockedHostname(host)) {
    return { ok: false, code: "EGRESS_BLOCKED", reason: "blocked_hostname" };
  }
  return { ok: true, url };
}
/**
 * @param {unknown} records
 * @returns {string[]}
 */
function toAddressList(records) {
  if (Array.isArray(records)) {
    /** @type {string[]} */
    const out = [];
    for (const item of /** @type {unknown[]} */ (records)) {
      if (typeof item === "string" && item.length > 0) out.push(item);
      else if (
        item &&
        typeof item === "object" &&
        "address" in item &&
        typeof item.address === "string" &&
        item.address.length > 0
      ) {
        out.push(item.address);
      }
    }
    return out;
  }
  if (
    records &&
    typeof records === "object" &&
    "address" in records &&
    typeof records.address === "string"
  ) {
    return [records.address];
  }
  return [];
}
/**
 * @param {unknown} targetUrl
 * @param {ResolveTargetOptions} [options]
 * @returns {Promise<ResolvedTargetResult>}
 */
export async function resolveAndValidateTarget(targetUrl, options = {}) {
  const structural = await validateTargetUrl(
    targetUrl,
    options.expectedOrigin ?? null,
    options,
  );
  if (!structural.ok) return structural;
  const url = structural.url;
  const host = normalizeHostname(url.hostname);
  const allowInsecure = options.allowInsecureHttpForTests === true;
  const allowSet =
    options.testPinnedLoopbackAddresses instanceof Set
      ? options.testPinnedLoopbackAddresses
      : new Set(options.testPinnedLoopbackAddresses || []);
  const isIp = host.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
  if (isIp) {
    if (isBlockedAddress(host)) {
      if (!(allowInsecure && allowSet.has(host))) {
        return { ok: false, code: "EGRESS_BLOCKED", reason: "blocked_address" };
      }
    }
    return {
      ok: true,
      url,
      pinnedAddress: host,
      pinnedFamily: host.includes(":") ? 6 : 4,
    };
  }
  /** @type {DnsLookupFn} */
  const lookup =
    options.lookup ??
    ((targetHost, lookupOpts) =>
      import("node:dns").then((dns) =>
        dns.promises.lookup(targetHost, lookupOpts),
      ));
  /** @type {unknown} */
  let records;
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    return { ok: false, code: "EGRESS_BLOCKED", reason: "dns_failed" };
  }
  const addresses = toAddressList(records);
  if (addresses.length === 0) {
    return { ok: false, code: "EGRESS_BLOCKED", reason: "empty_dns" };
  }
  for (const addr of addresses) {
    if (isBlockedAddress(addr) && !(allowInsecure && allowSet.has(addr))) {
      return { ok: false, code: "EGRESS_BLOCKED", reason: "blocked_address" };
    }
  }
  const pinned = addresses[0];
  return {
    ok: true,
    url,
    pinnedAddress: pinned,
    pinnedFamily: pinned.includes(":") ? 6 : 4,
  };
}
