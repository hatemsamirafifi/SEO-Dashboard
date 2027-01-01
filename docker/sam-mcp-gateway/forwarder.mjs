import https from "node:https";
import http from "node:http";
import {
  isBlockedAddress,
  filterForwardRequestHeaders,
  filterForwardResponseHeaders,
} from "./policy.mjs";

/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {import("node:https").RequestOptions} HttpsRequestOptions */
/** @typedef {string | Buffer | Array<string | Buffer> | undefined} CaInput */
/** @typedef {{
 *   url: URL;
 *   method?: string;
 *   headers?: Record<string, unknown>;
 *   customApiKeyHeader?: string | null;
 *   bodyBase64?: string | null;
 *   body?: string | null;
 *   timeoutMs?: number;
 *   maxResponseBytes?: number;
 *   pinnedAddress: string;
 *   pinnedFamily: 4 | 6;
 *   allowInsecureHttpForTests?: boolean;
 *   testPinnedLoopbackAddresses?: Iterable<string>;
 *   testCa?: CaInput;
 *   clientAbortSignal?: AbortSignal;
 *   res?: ServerResponse;
 * }} ForwardRequestInput
 */
/** @typedef {{
 *   maxRequestBytes?: number;
 *   maxResponseBytes?: number;
 *   maxConcurrency?: number;
 *   maxConcurrencyPerOrigin?: number;
 *   connectTimeoutMs?: number;
 *   idleTimeoutMs?: number;
 *   totalTimeoutMs?: number;
 *   testCa?: CaInput;
 * }} ForwardDeps
 */
/** @typedef {{
 *   status: number;
 *   code: string;
 *   message?: string;
 *   headers?: Record<string, string>;
 *   body?: string | null;
 *   bytes?: number;
 *   streamed?: boolean;
 *   streamedTooLarge?: boolean;
 * }} ForwardResult
 */

const DEFAULTS = {
  maxRequestBytes: 262144,
  maxResponseBytes: 1048576,
  maxConcurrency: 16,
  maxConcurrencyPerOrigin: 4,
  connectTimeoutMs: 10000,
  idleTimeoutMs: 15000,
  totalTimeoutMs: 30000,
};

let globalInFlight = 0;
/** @type {Map<string, number>} */
const perOrigin = new Map();

/**
 * @param {unknown} n
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
function clamp(n, lo, hi) {
  if (typeof n !== "number" || !Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, Math.floor(n)));
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isTlsError(err) {
  const errObj =
    err && typeof err === "object"
      ? /** @type {{ code?: unknown; message?: unknown }} */ (err)
      : null;
  const code = typeof errObj?.code === "string" ? errObj.code : "";
  const msg = typeof errObj?.message === "string" ? errObj.message : "";
  return (
    /^(?:ERR_(?:TLS|SSL|OSSL)_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|UNABLE_TO_VERIFY_LEAF_SIGNATURE$|UNABLE_TO_GET_ISSUER_CERT)/.test(
      code,
    ) || /TLS|SSL|certificate|altname/i.test(msg)
  );
}

/**
 * @param {string} addr
 * @param {ForwardRequestInput} input
 * @returns {boolean}
 */
function isLoopbackAllowed(addr, input) {
  if (input.allowInsecureHttpForTests !== true) return false;
  const allowSet =
    input.testPinnedLoopbackAddresses instanceof Set
      ? input.testPinnedLoopbackAddresses
      : new Set(input.testPinnedLoopbackAddresses || []);
  return allowSet.has(addr);
}

/**
 * @param {ForwardRequestInput} input
 * @param {ForwardDeps} [deps]
 * @returns {Promise<ForwardResult>}
 */
export async function forwardMcpRequest(input, deps = {}) {
  const opts = { ...DEFAULTS, ...deps };
  const maxResponseBytes = clamp(
    input.maxResponseBytes ?? opts.maxResponseBytes,
    1,
    2097152,
  );
  const totalTimeoutMs = clamp(
    input.timeoutMs ?? opts.totalTimeoutMs,
    100,
    120000,
  );
  const connectTimeoutMs = clamp(opts.connectTimeoutMs, 100, 60000);
  const idleTimeoutMs = clamp(opts.idleTimeoutMs, 100, 60000);

  const url = input.url;
  if (!(url instanceof URL) || !input.pinnedAddress || !input.pinnedFamily) {
    return {
      status: 400,
      code: "INVALID_ENDPOINT",
      message: "Invalid resolved endpoint.",
    };
  }
  const method = String(input.method || "POST").toUpperCase();
  if (!["POST", "GET", "DELETE"].includes(method)) {
    return {
      status: 405,
      code: "METHOD_NOT_ALLOWED",
      message: "Method not allowed.",
    };
  }

  const origin = url.origin;
  if (globalInFlight >= opts.maxConcurrency) {
    return {
      status: 429,
      code: "CONCURRENCY_LIMIT",
      message: "Global concurrency limit reached.",
    };
  }
  const cur = perOrigin.get(origin) || 0;
  if (cur >= opts.maxConcurrencyPerOrigin) {
    return {
      status: 429,
      code: "CONCURRENCY_LIMIT",
      message: "Per-origin concurrency limit reached.",
    };
  }
  globalInFlight++;
  perOrigin.set(origin, cur + 1);
  const release = () => {
    globalInFlight = Math.max(0, globalInFlight - 1);
    const c = perOrigin.get(origin) || 0;
    if (c <= 1) perOrigin.delete(origin);
    else perOrigin.set(origin, c - 1);
  };

  /** @type {Buffer | null} */
  let bodyBuffer = null;
  if (input.bodyBase64) {
    bodyBuffer = Buffer.from(input.bodyBase64, "base64");
  } else if (input.body) {
    bodyBuffer = Buffer.from(input.body, "utf8");
  }
  if (bodyBuffer && bodyBuffer.length > opts.maxRequestBytes) {
    release();
    return {
      status: 413,
      code: "REQUEST_TOO_LARGE",
      message: "Request body exceeds cap.",
    };
  }

  const filteredHeaders = filterForwardRequestHeaders(
    input.headers || {},
    input.customApiKeyHeader || null,
  );
  const isHttps = url.protocol === "https:";
  const transport = isHttps ? https : http;
  /** @type {Record<string, string>} */
  const reqHeaders = { ...filteredHeaders, host: url.host };
  if (bodyBuffer) reqHeaders["content-length"] = String(bodyBuffer.length);

  let settled = false;
  let totalBytes = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let idleTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let totalTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let connectTimer = null;
  /** @type {(() => void) | null} */
  let abortListener = null;

  return new Promise((resolve) => {
    /** @param {ForwardResult} result */
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      if (totalTimer) clearTimeout(totalTimer);
      if (connectTimer) clearTimeout(connectTimer);
      if (abortListener && input.clientAbortSignal) {
        input.clientAbortSignal.removeEventListener("abort", abortListener);
      }
      release();
      resolve(result);
    };

    /** @type {HttpsRequestOptions} */
    const reqOpts = {
      hostname: url.hostname,
      port: url.port ? Number(url.port) : isHttps ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method,
      headers: reqHeaders,
      agent: false,
      rejectUnauthorized: true,
      servername: isHttps ? url.hostname : undefined,
      lookup: (_host, lookupOpts, cb) => {
        if (lookupOpts && lookupOpts.all) {
          cb(null, [
            { address: input.pinnedAddress, family: input.pinnedFamily },
          ]);
          return;
        }
        cb(null, input.pinnedAddress, input.pinnedFamily);
      },
    };
    const ca = input.testCa ?? deps.testCa;
    if (ca) reqOpts.ca = ca;

    const req = transport.request(reqOpts, (res) => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      const resetIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          req.destroy();
          res.destroy();
          finish({
            status: 504,
            code: "IDLE_TIMEOUT",
            message: "Upstream idle timeout.",
          });
        }, idleTimeoutMs);
      };
      resetIdle();

      const status = res.statusCode || 0;
      if (status >= 300 && status < 400) {
        res.resume();
        res.destroy();
        finish({
          status: 502,
          code: "REDIRECT_BLOCKED",
          message: "Upstream redirects are blocked.",
        });
        return;
      }

      const declaredLength = Number(res.headers["content-length"]);
      if (
        Number.isFinite(declaredLength) &&
        declaredLength > maxResponseBytes
      ) {
        res.resume();
        res.destroy();
        finish({
          status: 502,
          code: "RESPONSE_TOO_LARGE",
          message: "Response exceeds cap.",
        });
        return;
      }

      const filtered = filterForwardResponseHeaders(res.headers || {});
      const streamRes = input.res;
      /** @type {Buffer[] | null} */
      const chunks = streamRes ? null : [];
      res.on("data", (/** @type {Buffer | string} */ chunk) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        resetIdle();
        totalBytes += buf.length;
        if (totalBytes > maxResponseBytes) {
          res.destroy();
          if (streamRes && streamRes.headersSent) {
            streamRes.destroy(new Error("RESPONSE_TOO_LARGE"));
            finish({
              status: 502,
              code: "RESPONSE_TOO_LARGE",
              message: "Response exceeds cap.",
              streamedTooLarge: true,
              headers: filtered,
            });
          } else {
            finish({
              status: 502,
              code: "RESPONSE_TOO_LARGE",
              message: "Response exceeds cap.",
              headers: filtered,
            });
          }
          return;
        }
        if (streamRes && streamRes.writable) {
          if (!streamRes.headersSent) {
            streamRes.statusCode = status;
            for (const [k, v] of Object.entries(filtered)) {
              streamRes.setHeader(k, v);
            }
            streamRes.setHeader("cache-control", "no-store");
          }
          streamRes.write(buf);
        } else if (chunks) {
          chunks.push(buf);
        }
      });
      res.on("end", () => {
        if (settled) return;
        if (idleTimer) clearTimeout(idleTimer);
        if (streamRes && streamRes.writable && !streamRes.writableEnded) {
          if (!streamRes.headersSent) {
            streamRes.statusCode = status;
            for (const [k, v] of Object.entries(filtered)) {
              streamRes.setHeader(k, v);
            }
            streamRes.setHeader("cache-control", "no-store");
          }
          streamRes.end();
        }
        finish({
          status,
          code: "OK",
          headers: filtered,
          body: chunks ? Buffer.concat(chunks).toString("utf8") : null,
          bytes: totalBytes,
          streamed: Boolean(streamRes),
        });
      });
      res.on("error", (err) => {
        if (settled) return;
        if (streamRes && streamRes.headersSent && !streamRes.writableEnded) {
          streamRes.destroy(err);
        }
        finish({
          status: 502,
          code: "UPSTREAM_ERROR",
          message: err?.message || "Upstream error.",
        });
      });
    });

    req.on("socket", (socket) => {
      const verifyPeer = () => {
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
        const addr = socket.remoteAddress ? String(socket.remoteAddress) : "";
        if (addr && isBlockedAddress(addr) && !isLoopbackAllowed(addr, input)) {
          socket.destroy(new Error("EGRESS_BLOCKED"));
          finish({
            status: 403,
            code: "EGRESS_BLOCKED",
            message: "Connected socket address blocked.",
          });
        }
      };
      socket.once(isHttps ? "secureConnect" : "connect", verifyPeer);
    });

    connectTimer = setTimeout(() => {
      req.destroy();
      finish({
        status: 504,
        code: "CONNECT_TIMEOUT",
        message: "Connect timeout.",
      });
    }, connectTimeoutMs);

    totalTimer = setTimeout(() => {
      req.destroy();
      finish({
        status: 504,
        code: "TOTAL_TIMEOUT",
        message: "Total request timeout.",
      });
    }, totalTimeoutMs);

    if (input.clientAbortSignal) {
      abortListener = () => {
        req.destroy();
        finish({
          status: 499,
          code: "CLIENT_ABORTED",
          message: "Client aborted.",
        });
      };
      if (input.clientAbortSignal.aborted) {
        abortListener();
        return;
      }
      input.clientAbortSignal.addEventListener("abort", abortListener, {
        once: true,
      });
    }

    req.on("error", (err) => {
      const code = isTlsError(err) ? "TLS_ERROR" : "UPSTREAM_ERROR";
      finish({
        status: 502,
        code,
        message:
          code === "TLS_ERROR" ? "TLS verification failed." : "Upstream error.",
      });
    });

    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}
