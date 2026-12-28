// Cursor codec for the resumable public-site crawler. Cursors are unpadded
// base64url JSON validated with Zod and bound to a single origin so callers
// cannot inject cross-origin URLs or arbitrary state between batches.

import { z } from "zod";

export const MAX_CURSOR_VISITED = 320;
export const MAX_CURSOR_QUEUE = 160;
const MAX_CURSOR_ENCODED_CHARS = 48_000;
const MAX_CURSOR_URL_CHARS = 2_048;

const crawlCursorStateSchema = z.object({
  origin: z.string().url(),
  visited: z
    .array(z.string().url().max(MAX_CURSOR_URL_CHARS))
    .max(MAX_CURSOR_VISITED),
  queue: z
    .array(z.string().url().max(MAX_CURSOR_URL_CHARS))
    .max(MAX_CURSOR_QUEUE),
  totalCrawled: z.number().int().min(0),
  failedCount: z.number().int().min(0),
  maxTotalPages: z.number().int().min(1).nullable(),
});

export type CrawlCursorState = z.infer<typeof crawlCursorStateSchema>;

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function fromBase64Url(token: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
  try {
    const padded =
      token.replaceAll("-", "+").replaceAll("_", "/") +
      "=".repeat((4 - (token.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function sameOrigin(url: string, origin: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.origin === origin
    );
  } catch {
    return false;
  }
}

export function decodeCrawlCursor(
  cursor: string,
  expectedOrigin: string,
): CrawlCursorState | null {
  if (cursor.length === 0 || cursor.length > MAX_CURSOR_ENCODED_CHARS) {
    return null;
  }
  const json = fromBase64Url(cursor);
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const parsed = crawlCursorStateSchema.safeParse(raw);
  if (!parsed.success) return null;
  const state = parsed.data;
  if (state.origin !== expectedOrigin) return null;
  if (
    state.visited.some((url) => !sameOrigin(url, expectedOrigin)) ||
    state.queue.some((url) => !sameOrigin(url, expectedOrigin))
  ) {
    return null;
  }
  return state;
}

export function encodeCrawlCursor(state: CrawlCursorState): string {
  const bounded: CrawlCursorState = {
    ...state,
    visited: state.visited.slice(-MAX_CURSOR_VISITED),
    queue: state.queue.slice(0, MAX_CURSOR_QUEUE),
  };
  return toBase64Url(JSON.stringify(bounded));
}

export function normalizeMaxTotalPages(
  value: number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value)) return null;
  return Math.max(1, Math.floor(value));
}
