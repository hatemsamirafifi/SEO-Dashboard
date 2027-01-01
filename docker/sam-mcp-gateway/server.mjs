import http from "node:http";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  resolveAndValidateTarget,
  validateCustomHeaderName,
  logGatewayEvent,
} from "./policy.mjs";
import { forwardMcpRequest } from "./forwarder.mjs";

const DEFAULT_CALLERS = ["openseo-app"];

function timingSafeEqualToken(a, b) {
  const ab = crypto.createHash("sha256").update(String(a)).digest();
  const bb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ab, bb);
}

function sendJson(res, status, body) {
  if (res.headersSent || res.writableEnded) return;
  const payload = JSON.stringify(body);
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

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on("data", (c) => {
      total += c.length;
      if (total > limit) {
        reject(new Error("REQUEST_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(c);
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

function validateForwardPayload(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return "Body must be a JSON object.";
  }
  if (typeof body.targetUrl !== "string") return "targetUrl must be a string.";
  if (
    body.headers !== undefined &&
    (body.headers === null ||
      typeof body.headers !== "object" ||
      Array.isArray(body.headers))
  ) {
    return "headers must be an object.";
  }
  if (
    body.customApiKeyHeader !== undefined &&
    body.customApiKeyHeader !== null &&
    !validateCustomHeaderName(body.customApiKeyHeader)
  ) {
    return "Invalid custom API key header.";
  }
  if (
    body.bodyBase64 !== undefined &&
    body.bodyBase64 !== null &&
    typeof body.bodyBase64 !== "string"
  ) {
    return "bodyBase64 must be a string.";
  }
  if (
    body.timeoutMs !== undefined &&
    body.timeoutMs !== null &&
    (typeof body.timeoutMs !== "number" ||
      !Number.isFinite(body.timeoutMs) ||
      body.timeoutMs < 0)
  ) {
    return "timeoutMs invalid.";
  }
  if (
    body.maxResponseBytes !== undefined &&
    body.maxResponseBytes !== null &&
    (typeof body.maxResponseBytes !== "number" ||
      !Number.isFinite(body.maxResponseBytes) ||
      body.maxResponseBytes < 0)
  ) {
    return "maxResponseBytes invalid.";
  }
  return null;
}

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
        .then(async (body) => {
          const validationError = validateForwardPayload(body);
          if (validationError) {
            sendJson(res, 400, {
              ok: false,
              code: "INVALID_ENDPOINT",
              message: validationError,
            });
            return;
          }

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
        .catch((err) => {
          const tooLarge = String(err?.message ?? "") === "REQUEST_TOO_LARGE";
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
