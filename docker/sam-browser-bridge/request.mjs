// HTTP request helpers for the isolated SAM browser bridge.

import crypto from "node:crypto";

const MAX_BODY_BYTES = 32 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const MIN_TIMEOUT_MS = 2_000;
const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_EXCERPT_CHARS = 8_000;
const MAX_EXCERPT_CHARS = 20_000;
const MIN_EXCERPT_CHARS = 500;

export class BodyError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return;
  try {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-store",
    });
    res.end(body);
  } catch {
    // Client already disconnected.
  }
}

export function isAuthorized(req, token) {
  const header = req.headers.authorization;
  if (typeof header !== "string") return false;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return false;
  const provided = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(token, "utf8");
  if (provided.length !== expected.length) {
    crypto.timingSafeEqual(expected, expected);
    return false;
  }
  try {
    return crypto.timingSafeEqual(provided, expected);
  } catch {
    return false;
  }
}

export function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (code) => {
      if (settled) return;
      settled = true;
      reject(new BodyError(code));
    };
    const declaredLength = Number(req.headers["content-length"] ?? "");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      req.resume();
      fail("payload_too_large");
      return;
    }
    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.resume();
        fail("payload_too_large");
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new BodyError("invalid_json"));
      }
    });
    req.on("error", () => fail("request_error"));
    req.on("aborted", () => fail("aborted"));
    req.on("close", () => {
      if (!settled && !req.complete) fail("aborted");
    });
  });
}

export function parseBrowseInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  const { url } = body;
  if (typeof url !== "string" || !url.trim()) {
    return { ok: false, error: "url must be a non-empty string." };
  }
  if (url.length > 4096) {
    return { ok: false, error: "url is too long." };
  }
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (body.timeoutMs !== undefined) {
    if (
      typeof body.timeoutMs !== "number" ||
      !Number.isFinite(body.timeoutMs)
    ) {
      return { ok: false, error: "timeoutMs must be a number." };
    }
    timeoutMs = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(MIN_TIMEOUT_MS, Math.round(body.timeoutMs)),
    );
  }
  let waitUntil = "domcontentloaded";
  if (body.waitUntil !== undefined) {
    const allowed = new Set([
      "load",
      "domcontentloaded",
      "networkidle",
      "commit",
    ]);
    if (typeof body.waitUntil !== "string" || !allowed.has(body.waitUntil)) {
      return { ok: false, error: "waitUntil is not supported." };
    }
    waitUntil = body.waitUntil;
  }
  let captureScreenshot = false;
  if (body.captureScreenshot !== undefined) {
    if (typeof body.captureScreenshot !== "boolean") {
      return { ok: false, error: "captureScreenshot must be a boolean." };
    }
    captureScreenshot = body.captureScreenshot;
  }
  let maxExcerptChars = DEFAULT_MAX_EXCERPT_CHARS;
  if (body.maxExcerptChars !== undefined) {
    if (
      typeof body.maxExcerptChars !== "number" ||
      !Number.isFinite(body.maxExcerptChars)
    ) {
      return { ok: false, error: "maxExcerptChars must be a number." };
    }
    maxExcerptChars = Math.min(
      MAX_EXCERPT_CHARS,
      Math.max(MIN_EXCERPT_CHARS, Math.round(body.maxExcerptChars)),
    );
  }
  return {
    ok: true,
    url: url.trim(),
    options: { timeoutMs, waitUntil, captureScreenshot, maxExcerptChars },
  };
}
