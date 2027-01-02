import { AppError } from "@/server/lib/errors";

const BLOCKED_HOSTS = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata",
  "169.254.169.254",
  "100.100.100.200",
]);

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
];

const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";

function normalizeHost(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.+$/, "");
}

function parseIpv4(address: string): number[] | null {
  if (!/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(address)) {
    return null;
  }
  const octets = address.split(".").map(Number);
  return octets.every((octet) => octet <= 255) ? octets : null;
}

function isBlockedIpv4([a, b]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function parseIpv6(address: string): number[] | null {
  // DNS/socket address strings may carry a zone identifier. URL literals with
  // zone identifiers are rejected by the WHATWG URL parser.
  const [host, zone, extra] = address.split("%");
  if (extra !== undefined || zone === "" || !host.includes(":")) return null;
  const lastColon = host.lastIndexOf(":");
  const tail = host.slice(lastColon + 1);
  const embedded = tail.includes(".") ? parseIpv4(tail) : null;
  if (tail.includes(".") && !embedded) return null;

  const value = embedded ? `${host.slice(0, lastColon + 1)}0:0` : host;
  const halves = value.split("::");
  const groups = halves.map((half) => (half ? half.split(":") : []));
  const count = groups.flat().length;
  if (
    halves.length > 2 ||
    (halves.length === 1 ? count !== 8 : count >= 8) ||
    groups.flat().some((group) => !/^[0-9a-f]{1,4}$/.test(group))
  ) {
    return null;
  }

  const [left, right = []] = groups;
  const parsed = [
    ...left.map((group) => Number.parseInt(group, 16)),
    ...Array.from({ length: 8 - count }, () => 0),
    ...right.map((group) => Number.parseInt(group, 16)),
  ];
  if (embedded) {
    parsed[6] = (embedded[0] << 8) | embedded[1];
    parsed[7] = (embedded[2] << 8) | embedded[3];
  }
  return parsed;
}

function isBlockedIpv6(groups: number[]): boolean {
  const [first, second, , , , sixth, high, low] = groups;
  const mapped =
    groups.slice(0, 5).every((group) => group === 0) && sixth === 0xffff;
  const nat64 =
    first === 0x64 &&
    second === 0xff9b &&
    groups.slice(2, 6).every((group) => group === 0);
  if (mapped || nat64) {
    return isBlockedIpv4([high >> 8, high & 0xff, low >> 8, low & 0xff]);
  }
  return (
    groups.slice(0, 6).every((group) => group === 0) ||
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80 ||
    (first & 0xffc0) === 0xfec0 ||
    (first & 0xff00) === 0xff00
  );
}

function isIpLiteral(host: string): boolean {
  return host.includes(":") || /^\d+(?:\.\d+){3}$/.test(host);
}

function isBlockedAddress(address: string): boolean {
  const host = normalizeHost(address);
  const ipv4 = parseIpv4(host);
  if (ipv4) return isBlockedIpv4(ipv4);
  const ipv6 = parseIpv6(host);
  return !ipv6 || isBlockedIpv6(ipv6);
}

function isBlockedHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  return (
    !host ||
    BLOCKED_HOSTS.has(host) ||
    BLOCKED_HOST_SUFFIXES.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix),
    ) ||
    (isIpLiteral(host) && isBlockedAddress(host))
  );
}

type DnsJsonAnswer = {
  type?: number;
  data?: string;
};

type DnsJsonResponse = {
  Status?: number;
  Answer?: DnsJsonAnswer[];
};

async function resolveAddressRecords(
  hostname: string,
  type: "A" | "AAAA",
): Promise<string[]> {
  const response = await fetch(
    `${DOH_ENDPOINT}?name=${encodeURIComponent(hostname)}&type=${type}`,
    {
      headers: { Accept: "application/dns-json" },
      signal: AbortSignal.timeout(2_500),
      redirect: "manual",
    },
  );

  if (!response.ok) throw new Error("DNS lookup failed.");

  const body: DnsJsonResponse = await response.json();
  if (body.Status !== 0) throw new Error("DNS lookup failed.");
  if (body.Answer === undefined) return [];

  const expectedType = type === "A" ? 1 : 28;
  return body.Answer.filter((answer) => answer.type === expectedType).map(
    (answer) => {
      if (typeof answer.data !== "string")
        throw new Error("Invalid DNS answer.");
      return answer.data;
    },
  );
}

export type StartUrlValidationOptions = {
  requireHttps?: boolean;
  failClosedOnDnsError?: boolean;
  dnsLookup?: (hostname: string, type: "A" | "AAAA") => Promise<string[]>;
};

async function hostnameResolvesToBlockedAddress(
  hostname: string,
  options: StartUrlValidationOptions,
): Promise<boolean> {
  const host = normalizeHost(hostname);
  if (isIpLiteral(host)) return false;
  const lookup = options.dnsLookup ?? resolveAddressRecords;
  const results = await Promise.allSettled(
    (["A", "AAAA"] as const).map(async (type) => lookup(host, type)),
  );
  const addresses = results.flatMap((result) =>
    result.status === "fulfilled" ? result.value : [],
  );
  return (
    addresses.some(isBlockedAddress) ||
    (options.failClosedOnDnsError === true &&
      (addresses.length === 0 ||
        results.some((result) => result.status === "rejected")))
  );
}

function parseHttpUrl(raw: string): URL {
  // Inspect the original authority before URL canonicalizes abbreviated,
  // hexadecimal, octal, or percent-encoded IPv4 hosts.
  const authority = /^https?:\/\/([^/?#]+)/i.exec(raw)?.[1];
  if (
    !authority ||
    authority.includes("@") ||
    authority.includes("%") ||
    /[\\\s]/.test(authority) ||
    /[\t\r\n]/.test(raw)
  ) {
    throw new AppError("VALIDATION_ERROR");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError("VALIDATION_ERROR");
  }
  if (parseIpv4(url.hostname) && authority.split(":")[0] !== url.hostname) {
    throw new AppError("VALIDATION_ERROR");
  }
  return url;
}

/**
 * Applies synchronous URL checks mid-crawl. DNS resolution is performed for
 * the start URL only, since per-link DoH lookups would slow the crawl.
 */
export function isCrawlableUrl(url: string): boolean {
  try {
    return !isBlockedHost(parseHttpUrl(url).hostname);
  } catch {
    return false;
  }
}

export async function normalizeAndValidateStartUrl(
  input: string,
  options: StartUrlValidationOptions = {},
): Promise<string> {
  let raw = input.trim();
  if (!/^https?:\/\//i.test(raw)) {
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw)) {
      throw new AppError("VALIDATION_ERROR");
    }
    raw = `https://${raw}`;
  }

  const parsed = parseHttpUrl(raw);
  if (options.requireHttps && parsed.protocol !== "https:") {
    throw new AppError("VALIDATION_ERROR");
  }
  if (
    isBlockedHost(parsed.hostname) ||
    (await hostnameResolvesToBlockedAddress(parsed.hostname, options))
  ) {
    throw new AppError("CRAWL_TARGET_BLOCKED");
  }
  parsed.hash = "";
  return parsed.toString();
}

export function validateExternalMcpEndpointUrl(
  input: string,
  options?: Pick<StartUrlValidationOptions, "dnsLookup">,
): Promise<string> {
  return normalizeAndValidateStartUrl(input, {
    ...options,
    requireHttps: true,
    failClosedOnDnsError: true,
  });
}
