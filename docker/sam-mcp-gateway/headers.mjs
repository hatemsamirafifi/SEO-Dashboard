const FORBIDDEN_HEADER_NAMES = new Set([
  "host",
  "accept",
  "accept-encoding",
  "authorization",
  "cache-control",
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "cookie",
  "cookie2",
  "expect",
  "keep-alive",
  "last-event-id",
  "origin",
  "referer",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "user-agent",
  "via",
  "forwarded",
  "x-real-ip",
  "x-host",
  "x-rewrite-url",
  "x-http-method",
  "x-http-method-override",
  "x-method-override",
  "x-openseo-caller",
]);
const FORBIDDEN_HEADER_PREFIXES = [
  "proxy-",
  "sec-",
  "cf-",
  "mcp-",
  "access-control-request-",
  "x-forwarded-",
  "x-original-",
  "x-envoy-",
];
const ALLOWED_FORWARD_REQUEST_HEADERS = new Set([
  "accept",
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
  "authorization",
]);
const ALLOWED_FORWARD_RESPONSE_HEADERS = new Set([
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
  "cache-control",
]);

/**
 * @param {unknown} name
 * @returns {boolean}
 */
export function validateCustomHeaderName(name) {
  const n = typeof name === "string" ? name.trim() : "";
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/i.test(n)) return false;
  const low = n.toLowerCase();
  if (FORBIDDEN_HEADER_NAMES.has(low)) return false;
  return !FORBIDDEN_HEADER_PREFIXES.some((prefix) => low.startsWith(prefix));
}

/**
 * @param {Record<string, unknown> | undefined} headers
 * @param {string | null | undefined} customApiKeyHeader
 * @returns {Record<string, string>}
 */
export function filterForwardRequestHeaders(headers, customApiKeyHeader) {
  /** @type {Record<string, string>} */
  const out = {};
  const custom = customApiKeyHeader
    ? String(customApiKeyHeader).trim().toLowerCase()
    : null;
  const usableCustom =
    custom && validateCustomHeaderName(custom) ? custom : null;
  for (const [k, v] of Object.entries(headers || {})) {
    if (typeof v !== "string" || /[\r\n]/.test(v) || v.includes("\u0000"))
      continue;
    const key = String(k).toLowerCase();
    if (ALLOWED_FORWARD_REQUEST_HEADERS.has(key)) {
      out[key] = v;
    } else if (usableCustom && key === usableCustom) {
      out[key] = v;
    }
  }
  return out;
}

/**
 * @param {Record<string, unknown> | undefined} headers
 * @returns {Record<string, string>}
 */
export function filterForwardResponseHeaders(headers) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const key = String(k).toLowerCase();
    if (ALLOWED_FORWARD_RESPONSE_HEADERS.has(key) && typeof v === "string") {
      out[key] = v;
    }
  }
  return out;
}

/**
 * @param {unknown} value
 * @returns {unknown}
 */
export function redactForLog(value) {
  if (value == null || typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(redactForLog);
  if (typeof value === "object") {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = /token|secret|key|authorization|password|cookie/i.test(k)
        ? "[REDACTED]"
        : redactForLog(v);
    }
    return out;
  }
  return value;
}

/**
 * @typedef {{
 *   event?: string;
 *   method?: string;
 *   origin?: string;
 *   status?: number;
 *   code?: string;
 *   durationMs?: number;
 *   bytes?: number | null;
 *   caller?: string;
 * }} GatewayLogEvent
 * @typedef {{ log?: (line: string) => void; info?: (line: string) => void }} GatewayLogger
 */

/**
 * @param {GatewayLogEvent | null | undefined} event
 * @param {GatewayLogger | undefined} logger
 * @returns {GatewayLogEvent & { ts: string }}
 */
export function logGatewayEvent(event, logger) {
  const safe = {
    ts: new Date().toISOString(),
    event: event?.event,
    method: event?.method,
    origin: event?.origin,
    status: event?.status,
    code: event?.code,
    durationMs: event?.durationMs,
    bytes: event?.bytes,
    caller: event?.caller,
  };
  const line = JSON.stringify(safe);
  if (logger && typeof logger.log === "function") logger.log(line);
  else if (logger && typeof logger.info === "function") logger.info(line);
  else console.log(line);
  return safe;
}
