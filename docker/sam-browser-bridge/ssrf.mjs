// SSRF policy for the isolated SAM browser bridge.
//
// Validates every browser request URL (main document, redirects, and
// subresources) before Chromium is allowed to contact it. Hostnames are
// resolved with dns.promises.lookup and every returned address is checked
// against loopback, RFC1918, CGNAT, link-local/metadata, ULA, benchmark,
// multicast, reserved, and IPv4-mapped IPv6 ranges.

import dns from "node:dns";

/** @typedef {(hostname: string, options: { all: true; verbatim: true }) => Promise<unknown>} LookupFn */
/** @typedef {{ ok: true; url: URL; addresses: string[] } | { ok: false; reason: string }} BrowserUrlValidation */

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "open-seo-dev",
  "openseo-dev-app",
  "openseo-scheduler",
  "searxng",
  "sam-browser-bridge",
]);

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
];

/** @param {string} hostname */
function normalizeHostname(hostname) {
  let host = String(hostname ?? "")
    .trim()
    .toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  if (host.includes("%")) {
    host = host.slice(0, host.indexOf("%"));
  }
  while (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  return host;
}

/**
 * @param {string} address
 * @returns {number[] | null}
 */
function parseIpv4(address) {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  /** @type {number[]} */
  const octets = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

/**
 * @param {number[]} octets
 * @returns {boolean}
 */
function isBlockedIpv4Octets(octets) {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast / reserved (>= 224.0.0.0)
  return false;
}

/**
 * @param {string} part
 * @returns {number[] | null}
 */
function parseIpv6Half(part) {
  if (part === "") return [];
  /** @type {number[]} */
  const groups = [];
  for (const raw of part.split(":")) {
    if (!/^[0-9a-f]{1,4}$/i.test(raw)) return null;
    groups.push(Number.parseInt(raw, 16));
  }
  return groups;
}

/**
 * @param {string} address
 * @returns {number[] | null}
 */
function parseIpv6Groups(address) {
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
  /** @type {number[] | null} */
  let groups;
  if (halves.length === 2) {
    const left = parseIpv6Half(halves[0]);
    const right = parseIpv6Half(halves[1]);
    if (!left || !right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    /** @type {number[]} */
    const zeros = Array.from({ length: missing }, () => 0);
    groups = [...left, ...zeros, ...right];
  } else {
    groups = parseIpv6Half(input);
    if (!groups || groups.length !== 8) return null;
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
function isBlockedIpv6Groups(groups) {
  const first = groups[0];
  if (groups.every((group) => group === 0)) return true; // ::
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) {
    return true; // ::1
  }
  // IPv4-mapped ::ffff:0:0/96 — validate the mapped IPv4 address.
  if (
    groups.slice(0, 5).every((group) => group === 0) &&
    groups[5] === 0xffff
  ) {
    const octets = [
      (groups[6] >> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >> 8) & 0xff,
      groups[7] & 0xff,
    ];
    return isBlockedIpv4Octets(octets);
  }
  // ::/96 IPv4-compatible / unspecified legacy range.
  if (groups.slice(0, 6).every((group) => group === 0)) return true;
  // NAT64 well-known prefix 64:ff9b::/96 — validate embedded IPv4.
  if (
    first === 0x0064 &&
    groups[1] === 0xff9b &&
    groups.slice(2, 6).every((group) => group === 0)
  ) {
    const octets = [
      (groups[6] >> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >> 8) & 0xff,
      groups[7] & 0xff,
    ];
    return isBlockedIpv4Octets(octets);
  }
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 (incl. fd00:ec2::254)
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

/**
 * @param {string} address
 * @returns {boolean}
 */
function isBlockedAddress(address) {
  const host = normalizeHostname(address);
  if (!host) return true;
  const ipv4 = parseIpv4(host);
  if (ipv4) return isBlockedIpv4Octets(ipv4);
  const ipv6 = parseIpv6Groups(host);
  if (ipv6) return isBlockedIpv6Groups(ipv6);
  return true; // fail closed on unrecognized address shapes
}

/** @param {string} host */
function isIpLiteralHost(host) {
  if (host.includes(":")) return true;
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

/** @param {string} host */
function isBlockedHostname(host) {
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)))
    return true;
  if (isIpLiteralHost(host)) return false;
  if (!host.includes(".")) return true; // single-label host
  return false;
}

/**
 * @param {string | undefined} raw
 * @returns {Set<string>}
 */
function parseTestOrigins(raw) {
  /** @type {Set<string>} */
  const origins = new Set();
  if (!raw) return origins;
  for (const entry of String(raw).split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      const isHttp =
        parsed.protocol === "http:" || parsed.protocol === "https:";
      if (
        isHttp &&
        parsed.origin === trimmed.replace(/\/$/, "").toLowerCase()
      ) {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed test origin entries.
    }
  }
  return origins;
}

/**
 * @param {string} host
 * @param {LookupFn} lookup
 * @returns {Promise<string[] | null>}
 */
async function resolveAddresses(host, lookup) {
  /** @type {unknown} */
  let records;
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    return null;
  }
  if (!Array.isArray(records)) {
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
  /** @type {string[]} */
  const out = [];
  for (const item of records) {
    /** @type {unknown} */
    const record = item;
    if (typeof record === "string" && record.length > 0) {
      out.push(record);
    } else if (
      record &&
      typeof record === "object" &&
      "address" in record &&
      typeof record.address === "string" &&
      record.address.length > 0
    ) {
      out.push(record.address);
    }
  }
  return out;
}

// Test-only escape hatch: SAM_BROWSER_ALLOW_TEST_ORIGINS is a comma-separated
// list of exact http(s) origins (http://host:port). It is never set in any
// compose file and is intended strictly for local integration tests.
/**
 * @param {string} rawUrl
 * @param {{ lookup?: LookupFn; allowTestOrigins?: string }} [opts]
 * @returns {Promise<BrowserUrlValidation>}
 */
export async function validateBrowserUrl(rawUrl, opts = {}) {
  /** @type {URL} */
  let parsed;
  try {
    parsed = new URL(String(rawUrl ?? "").trim());
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "blocked_scheme" };
  }
  const host = normalizeHostname(parsed.hostname);
  if (!host) return { ok: false, reason: "invalid_hostname" };

  /** @type {LookupFn} */
  const lookup = opts.lookup ?? dns.promises.lookup;
  const testOrigins = parseTestOrigins(
    opts.allowTestOrigins ?? process.env.SAM_BROWSER_ALLOW_TEST_ORIGINS,
  );
  if (testOrigins.has(parsed.origin)) {
    const resolved = await resolveAddresses(host, lookup);
    return { ok: true, url: parsed, addresses: resolved ?? [] };
  }

  if (isBlockedHostname(host)) {
    return { ok: false, reason: "blocked_hostname" };
  }

  const addresses = await resolveAddresses(host, lookup);
  if (addresses === null) return { ok: false, reason: "dns_resolution_failed" };
  if (addresses.length === 0) return { ok: false, reason: "empty_dns_result" };

  for (const address of addresses) {
    if (isBlockedAddress(address)) {
      return { ok: false, reason: "blocked_address" };
    }
  }
  return { ok: true, url: parsed, addresses };
}
