import http from "node:http";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  resolveAndValidateTarget,
  validateCustomHeaderName,
  logGatewayEvent,
} from "./policy.mjs";
import { forwardMcpRequest } from "./forwarder.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {import("./headers.mjs").GatewayLogger} GatewayLogger */
/** @typedef {import("./policy.mjs").DnsLookupFn} DnsLookupFn */
/** @typedef {import("./forwarder.mjs").CaInput} CaInput */
/** @typedef {{
 *   token?: string;
 *   allowedCallers?: string[];
 *   allowInsecureHttpForTests?: boolean;
 *   maxRequestBytes?: number;
 *   maxEnvelopeBytes?: number;
 *   maxResponseBytes?: number;
 *   maxConcurrency?: number;
 *   maxConcurrencyPerOrigin?: number;
 *   connectTimeoutMs?: number;
 *   idleTimeoutMs?: number;
 *   lookup?: DnsLookupFn;
 *   testPinnedLoopbackAddresses?: Iterable<string>;
 *   testCa?: CaInput;
 *   logger?: GatewayLogger;
 * }} GatewayServerOptions
 */
/** @typedef {{
 *   targetUrl: string;
 *   expectedOrigin?: string | null;
 *   method?: string;
 *   headers?: Record<string, unknown>;
 *   customApiKeyHeader?: string | null;
 *   bodyBase64?: string | null;
 *   timeoutMs?: number | null;
 *   maxResponseBytes?: number | null;
 * }} ForwardPayload
 */

const DEFAULT_CALLERS = ["openseo-app"];

/**
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function timingSafeEqualToken(a, b) {
  const ab = crypto.createHash("sha256").update(String(a)).digest();
  const bb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * @param {ServerResponse} res
 * @param {number} status
 * @param {{ ok?: boolean; code?: string; [key: string]: unknown }} body
 */
function sendJson(res, status, body) {
  if (res.headersSent || res.writableEnded) return;
  const payload = JSON.stringify(body);
  /** @type {Record<string, string | number>} */
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  };
  if (body && body.ok === false && typeof body.code === "string") {
    headers["x-sam-mcp-gateway-error"] = body.code;
  }
  res.writeHead(status, headers);
  res.end(payload);
}

/**
 * @param {IncomingMessage} req
 * @param {number} limit
 * @returns {Promise<unknown>}
 */
function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    let total = 0;
    /** @type {Buffer[]} */
    const chunks = [];
    req.on("data", (/** @type {Buffer | string} */ c) => {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
      total += buf.length;
      if (total > limit) {
        reject(new Error("REQUEST_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });
    req.on("error", reject);
  });
}

/**
 * @param {unknown} raw
 * @returns {raw is Record<string, unknown>}
 */
function isRecord(raw) {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

/**
 * @param {unknown} raw
 * @returns {{ ok: true; payload: ForwardPayload } | { ok: false; error: string }}
 */
function validateForwardPayload(raw) {
  if (!isRecord(raw)) {
    return { ok: false, error: "Body must be a JSON object." };
  }
  /** @type {Record<string, unknown>} */
  const body = raw;
  if (typeof body.targetUrl !== "string") {
    return { ok: false, error: "targetUrl must be a string." };
  }
  const headers =
    body.headers === undefined
      ? undefined
      : isRecord(body.headers)
        ? body.headers
        : null;
  if (headers === null) {
    return { ok: false, error: "headers must be an object." };
  }
  if (
    body.customApiKeyHeader !== undefined &&
    body.customApiKeyHeader !== null &&
    !validateCustomHeaderName(body.customApiKeyHeader)
  ) {
    return { ok: false, error: "Invalid custom API key header." };
  }
  if (
    body.bodyBase64 !== undefined &&
    body.bodyBase64 !== null &&
    typeof body.bodyBase64 !== "string"
  ) {
    return { ok: false, error: "bodyBase64 must be a string." };
  }
  if (
    body.timeoutMs !== undefined &&
    body.timeoutMs !== null &&
    (typeof body.timeoutMs !== "number" ||
      !Number.isFinite(body.timeoutMs) ||
      body.timeoutMs < 0)
  ) {
    return { ok: false, error: "timeoutMs invalid." };
  }
  if (
    body.maxResponseBytes !== undefined &&
    body.maxResponseBytes !== null &&
    (typeof body.maxResponseBytes !== "number" ||
      !Number.isFinite(body.maxResponseBytes) ||
      body.maxResponseBytes < 0)
  ) {
    return { ok: false, error: "maxResponseBytes invalid." };
  }
  return {
    ok: true,
    payload: /** @type {ForwardPayload} */ ({
      targetUrl: body.targetUrl,
      expectedOrigin:
        typeof body.expectedOrigin === "string" ? body.expectedOrigin : null,
      method: typeof body.method === "string" ? body.method : undefined,
      headers,
      customApiKeyHeader:
        typeof body.customApiKeyHeader === "string"
          ? body.customApiKeyHeader
          : null,
      bodyBase64: typeof body.bodyBase64 === "string" ? body.bodyBase64 : null,
      timeoutMs:
        typeof body.timeoutMs === "number" ? body.timeoutMs : undefined,
      maxResponseBytes:
        typeof body.maxResponseBytes === "number"
          ? body.maxResponseBytes
          : undefined,
    }),
  };
}

/**
 * @param {GatewayServerOptions} [options]
 * @returns {import("node:http").Server}
 */
export function createGatewayServer(options = {}) {
  const token = options.token ?? "";
  const allowedCallers = new Set(
    (options.allowedCallers ?? DEFAULT_CALLERS).map((c) =>
      String(c).toLowerCase(),
    ),
  );
  const allowInsecureHttpForTests = options.allowInsecureHttpForTests === true;
  const maxRequestBytes = options.maxRequestBytes ?? 262144;
  const maxEnvelopeBytes = options.maxEnvelopeBytes ?? 524288;
  const maxResponseBytes = options.maxResponseBytes ?? 1048576;
  const logger = options.logger;

  const server = http.createServer((req, res) => {
    const start = Date.now();
    const reqUrl = req.url ?? "";

    if (req.method === "CONNECT") {
      res.writeHead(405, {
        "content-type": "application/json",
        connection: "close",
      });
      res.end(JSON.stringify({ ok: false, code: "METHOD_NOT_ALLOWED" }));
      return;
    }

    if (
      /^https?:\/\//i.test(reqUrl) ||
      /[\\\s]/.test(reqUrl) ||
      reqUrl.includes("\0")
    ) {
      logGatewayEvent(
        { event: "proxy_form_rejected", method: req.method },
        logger,
      );
      sendJson(res, 400, {
        ok: false,
        code: "INVALID_ENDPOINT",
        message: "Proxy-form targets are not supported.",
      });
      return;
    }

    if (req.method === "GET" && reqUrl === "/health") {
      sendJson(res, 200, {
        ok: true,
        service: "sam-mcp-gateway",
        status: "ok",
      });
      return;
    }

    if (req.method === "POST" && reqUrl === "/v1/mcp/forward") {
      if (!token) {
        sendJson(res, 503, {
          ok: false,
          code: "GATEWAY_DISABLED",
          message: "Gateway token is not configured.",
        });
        return;
      }
      const auth = req.headers.authorization;
      if (
        typeof auth !== "string" ||
        !auth.startsWith("Bearer ") ||
        !timingSafeEqualToken(auth.slice(7), token)
      ) {
        sendJson(res, 401, { ok: false, code: "AUTHENTICATION_FAILED" });
        return;
      }
      const callerHeader = String(req.headers["x-openseo-caller"] ?? "")
        .trim()
        .toLowerCase();
      if (!callerHeader || !allowedCallers.has(callerHeader)) {
        sendJson(res, 403, { ok: false, code: "PERMISSION_DENIED" });
        return;
      }

      const clientAbort = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) clientAbort.abort();
      };
      res.once("close", onClose);

      readJsonBody(req, maxEnvelopeBytes)
        .then(async (rawBody) => {
          const validated = validateForwardPayload(rawBody);
          if (!validated.ok) {
            sendJson(res, 400, {
              ok: false,
              code: "INVALID_ENDPOINT",
              message: validated.error,
            });
            return;
          }
          const body = validated.payload;

          const resolved = await resolveAndValidateTarget(body.targetUrl, {
            expectedOrigin: body.expectedOrigin ?? null,
            allowInsecureHttpForTests,
            lookup: options.lookup,
            testPinnedLoopbackAddresses: options.testPinnedLoopbackAddresses,
          });
          if (!resolved.ok) {
            sendJson(res, 400, {
              ok: false,
              code: resolved.code,
              message: resolved.reason ?? "Endpoint blocked.",
            });
            return;
          }

          const method = body.method ?? "POST";
          const result = await forwardMcpRequest(
            {
              url: resolved.url,
              method,
              headers: body.headers ?? {},
              customApiKeyHeader: body.customApiKeyHeader ?? null,
              bodyBase64: body.bodyBase64 ?? null,
              timeoutMs: body.timeoutMs ?? undefined,
              maxResponseBytes: body.maxResponseBytes ?? maxResponseBytes,
              pinnedAddress: resolved.pinnedAddress,
              pinnedFamily: resolved.pinnedFamily,
              allowInsecureHttpForTests,
              testPinnedLoopbackAddresses: options.testPinnedLoopbackAddresses,
              testCa: options.testCa,
              clientAbortSignal: clientAbort.signal,
              res,
            },
            {
              maxRequestBytes,
              maxResponseBytes,
              maxConcurrency: options.maxConcurrency ?? 16,
              maxConcurrencyPerOrigin: options.maxConcurrencyPerOrigin ?? 4,
              connectTimeoutMs: options.connectTimeoutMs ?? 10000,
              idleTimeoutMs: options.idleTimeoutMs ?? 15000,
            },
          );

          logGatewayEvent(
            {
              event: "forward_result",
              method,
              origin: resolved.url.origin,
              status: result.status,
              code: result.code,
              durationMs: Date.now() - start,
              bytes: result.bytes ?? null,
              caller: callerHeader,
            },
            logger,
          );

          if (!res.headersSent && !res.writableEnded) {
            sendJson(res, result.status, {
              ok: false,
              code: result.code,
              message: result.message ?? "Gateway forwarding failed.",
            });
          }
        })
        .catch((/** @type {unknown} */ err) => {
          const msg =
            err && typeof err === "object" && "message" in err
              ? String(err.message)
              : "";
          const tooLarge = msg === "REQUEST_TOO_LARGE";
          sendJson(res, tooLarge ? 413 : 400, {
            ok: false,
            code: tooLarge ? "REQUEST_TOO_LARGE" : "INVALID_ENDPOINT",
            message: "Request body rejected.",
          });
        })
        .finally(() => {
          res.removeListener("close", onClose);
        });
      return;
    }

    sendJson(res, reqUrl === "/v1/mcp/forward" ? 405 : 404, {
      ok: false,
      code: reqUrl === "/v1/mcp/forward" ? "METHOD_NOT_ALLOWED" : "NOT_FOUND",
    });
  });

  server.on("connect", (_req, socket) => {
    try {
      socket.write(
        "HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n",
      );
      socket.destroy();
    } catch {
      // Ignore closed socket errors.
    }
  });

  return server;
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT ?? 4320);
  const host = process.env.HOST ?? "0.0.0.0";
  const token = process.env.SAM_MCP_GATEWAY_TOKEN ?? "";
  const callers = (process.env.SAM_MCP_GATEWAY_ALLOWED_CALLERS ?? "openseo-app")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const server = createGatewayServer({
    token,
    allowedCallers: callers,
    allowInsecureHttpForTests: false,
  });
  server.listen(port, host, () => {
    logGatewayEvent(
      {
        event: "listening",
        method: "GET",
        origin: `http://${host}:${port}`,
        status: 200,
        code: "OK",
        caller: "local",
      },
      console,
    );
  });
}
