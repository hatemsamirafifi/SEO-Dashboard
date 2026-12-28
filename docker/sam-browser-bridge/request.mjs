// HTTP request helpers for the isolated SAM browser bridge.

import crypto from "node:crypto";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {"load" | "domcontentloaded" | "networkidle" | "commit"} WaitUntilMode */
/** @typedef {{ timeoutMs: number; waitUntil: WaitUntilMode; captureScreenshot: boolean; maxExcerptChars: number }} BrowseOptions */
/** @typedef {{ ok: true; url: string; options: BrowseOptions } | { ok: false; error: string }} ParsedBrowseInput */

const MAX_BODY_BYTES = 32 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const MIN_TIMEOUT_MS = 2_000;
const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_EXCERPT_CHARS = 8_000;
const MAX_EXCERPT_CHARS = 20_000;
const MIN_EXCERPT_CHARS = 500;

export class BodyError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/**
 * @param {ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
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

/**
 * @param {IncomingMessage} req
 * @param {string} token
 * @returns {boolean}
 */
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

/**
 * @param {IncomingMessage} req
 * @returns {Promise<unknown>}
 */
export function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let settled = false;
    /** @param {string} code */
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
    req.on("data", (/** @type {Buffer} */ chunk) => {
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

/**
 * @param {unknown} body
 * @returns {ParsedBrowseInput}
 */
export function parseBrowseInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  /** @type {unknown} */
  const url = "url" in body ? body.url : undefined;
  /** @type {unknown} */
  const rawTimeoutMs = "timeoutMs" in body ? body.timeoutMs : undefined;
  /** @type {unknown} */
  const rawWaitUntil = "waitUntil" in body ? body.waitUntil : undefined;
  /** @type {unknown} */
  const rawCaptureScreenshot =
    "captureScreenshot" in body ? body.captureScreenshot : undefined;
  /** @type {unknown} */
  const rawMaxExcerptChars =
    "maxExcerptChars" in body ? body.maxExcerptChars : undefined;

  if (typeof url !== "string" || !url.trim()) {
    return { ok: false, error: "url must be a non-empty string." };
  }
  if (url.length > 4096) {
    return { ok: false, error: "url is too long." };
  }
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (rawTimeoutMs !== undefined) {
    if (typeof rawTimeoutMs !== "number" || !Number.isFinite(rawTimeoutMs)) {
      return { ok: false, error: "timeoutMs must be a number." };
    }
    timeoutMs = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(MIN_TIMEOUT_MS, Math.round(rawTimeoutMs)),
    );
  }
  /** @type {WaitUntilMode} */
  let waitUntil = "domcontentloaded";
  if (rawWaitUntil !== undefined) {
    if (
      rawWaitUntil !== "load" &&
      rawWaitUntil !== "domcontentloaded" &&
      rawWaitUntil !== "networkidle" &&
      rawWaitUntil !== "commit"
    ) {
      return { ok: false, error: "waitUntil is not supported." };
    }
    waitUntil = rawWaitUntil;
  }
  let captureScreenshot = false;
  if (rawCaptureScreenshot !== undefined) {
    if (typeof rawCaptureScreenshot !== "boolean") {
      return { ok: false, error: "captureScreenshot must be a boolean." };
    }
    captureScreenshot = rawCaptureScreenshot;
  }
  let maxExcerptChars = DEFAULT_MAX_EXCERPT_CHARS;
  if (rawMaxExcerptChars !== undefined) {
    if (
      typeof rawMaxExcerptChars !== "number" ||
      !Number.isFinite(rawMaxExcerptChars)
    ) {
      return { ok: false, error: "maxExcerptChars must be a number." };
    }
    maxExcerptChars = Math.min(
      MAX_EXCERPT_CHARS,
      Math.max(MIN_EXCERPT_CHARS, Math.round(rawMaxExcerptChars)),
    );
  }
  return {
    ok: true,
    url: url.trim(),
    options: { timeoutMs, waitUntil, captureScreenshot, maxExcerptChars },
  };
}
