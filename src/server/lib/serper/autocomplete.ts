import { z } from "zod";
import type {
  SerperAutocompleteResult,
  SerperAutocompleteSuggestion,
  SerperMarketConfig,
} from "./types";

const SERPER_AUTOCOMPLETE_URL = "https://google.serper.dev/autocomplete";

const SERPER_COUNTRY_MAP = new Map<number, { gl: string; name: string }>([
  [2818, { gl: "eg", name: "Egypt" }],
  [2682, { gl: "sa", name: "Saudi Arabia" }],
  [2784, { gl: "ae", name: "United Arab Emirates" }],
  [2414, { gl: "kw", name: "Kuwait" }],
  [2634, { gl: "qa", name: "Qatar" }],
  [2840, { gl: "us", name: "United States" }],
  [2826, { gl: "uk", name: "United Kingdom" }],
]);

export function resolveSerperMarket(
  locationCode: number,
  languageCode?: string | null,
): SerperMarketConfig | null {
  const country = SERPER_COUNTRY_MAP.get(locationCode);
  if (!country) return null;
  const hl = (languageCode ?? "ar").trim().toLowerCase() || "ar";
  return {
    locationCode,
    gl: country.gl,
    hl,
    countryName: country.name,
  };
}

/**
 * Normalizes whitespace and strips Arabic tatweel/control characters while
 * preserving meaningful Arabic letter variants (أ/إ/آ vs ا, ة vs ه, ى vs ي)
 * so distinct search intents are never collapsed.
 */
export function normalizeSerperQuery(raw: string): string {
  return raw
    .replace(/[\u0640\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const suggestionEntrySchema = z.union([
  z.string(),
  z
    .object({
      value: z.string(),
      type: z.string().nullable().optional(),
      relevance: z.number().nullable().optional(),
    })
    .passthrough(),
]);

const serperAutocompleteResponseSchema = z
  .object({
    suggestions: z.array(suggestionEntrySchema).optional().default([]),
  })
  .passthrough();

export class SerperAutocompleteError extends Error {
  readonly code:
    | "AUTH_FAILED"
    | "QUOTA_EXHAUSTED"
    | "RATE_LIMITED"
    | "TIMEOUT"
    | "PROVIDER_UNAVAILABLE"
    | "INVALID_RESPONSE"
    | "UNSUPPORTED_MARKET";
  readonly status: number | null;
  readonly retryAfterMs: number | null;
  readonly responseBody: string | null;

  constructor(
    message: string,
    options: {
      code: SerperAutocompleteError["code"];
      status?: number | null;
      retryAfterMs?: number | null;
      responseBody?: string | null;
    },
  ) {
    super(message);
    this.name = "SerperAutocompleteError";
    this.code = options.code;
    this.status = options.status ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.responseBody = options.responseBody ?? null;
  }
}

function classifyHttpError(
  status: number,
  body: string,
  retryAfterHeader: string | null,
): SerperAutocompleteError {
  const safeBody = body.slice(0, 500);
  if (status === 401 || status === 403) {
    return new SerperAutocompleteError("Serper.dev authentication failed.", {
      code: "AUTH_FAILED",
      status,
      responseBody: safeBody,
    });
  }
  if (
    status === 402 ||
    /quota|credit|exhaust|insufficient|not enough/i.test(body)
  ) {
    return new SerperAutocompleteError("Serper.dev quota exhausted.", {
      code: "QUOTA_EXHAUSTED",
      status,
      responseBody: safeBody,
    });
  }
  if (status === 429) {
    const parsedSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
    const retryAfterMs =
      Number.isFinite(parsedSec) && parsedSec > 0 ? parsedSec * 1000 : null;
    return new SerperAutocompleteError("Serper.dev rate limit exceeded.", {
      code: "RATE_LIMITED",
      status,
      retryAfterMs,
      responseBody: safeBody,
    });
  }
  if (status >= 500) {
    return new SerperAutocompleteError("Serper.dev upstream unavailable.", {
      code: "PROVIDER_UNAVAILABLE",
      status,
      responseBody: safeBody,
    });
  }
  return new SerperAutocompleteError(
    `Serper.dev request failed with status ${status}.`,
    { code: "INVALID_RESPONSE", status, responseBody: safeBody },
  );
}

/**
 * Single-shot Serper Autocomplete lookup (`POST https://google.serper.dev/autocomplete`).
 * Zero automatic retries.
 */
export async function fetchSerperAutocomplete(
  input: {
    query: string;
    locationCode: number;
    languageCode?: string | null;
    signal?: AbortSignal;
  },
  options: {
    apiKey: string;
    fetchFn?: typeof fetch;
  },
): Promise<SerperAutocompleteResult> {
  const market = resolveSerperMarket(input.locationCode, input.languageCode);
  if (!market) {
    throw new SerperAutocompleteError(
      `Unsupported Serper market locationCode=${input.locationCode}.`,
      { code: "UNSUPPORTED_MARKET" },
    );
  }
  const normalizedQuery = normalizeSerperQuery(input.query);
  if (!normalizedQuery) {
    throw new SerperAutocompleteError("Query must not be empty.", {
      code: "INVALID_RESPONSE",
    });
  }

  let response: Response;
  try {
    response = await (options.fetchFn ?? fetch)(SERPER_AUTOCOMPLETE_URL, {
      method: "POST",
      headers: {
        "X-API-KEY": options.apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        q: normalizedQuery,
        gl: market.gl,
        hl: market.hl,
      }),
      signal: input.signal ?? AbortSignal.timeout(15_000),
    });
  } catch (err) {
    if (
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError")
    ) {
      throw new SerperAutocompleteError("Serper.dev autocomplete timed out.", {
        code: "TIMEOUT",
      });
    }
    throw new SerperAutocompleteError(
      `Serper.dev network error: ${err instanceof Error ? err.message : String(err)}`,
      { code: "PROVIDER_UNAVAILABLE" },
    );
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw classifyHttpError(
      response.status,
      body,
      response.headers.get("retry-after"),
    );
  }

  let rawJson: unknown;
  try {
    rawJson = await response.json();
  } catch {
    throw new SerperAutocompleteError(
      "Serper.dev autocomplete returned invalid JSON.",
      { code: "INVALID_RESPONSE", status: response.status },
    );
  }

  const parsed = serperAutocompleteResponseSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new SerperAutocompleteError(
      "Serper.dev autocomplete response failed schema validation.",
      { code: "INVALID_RESPONSE", status: response.status },
    );
  }

  const seen = new Set<string>();
  const suggestions: SerperAutocompleteSuggestion[] = [];
  for (const item of parsed.data.suggestions) {
    const rawValue = typeof item === "string" ? item : item.value;
    const value = normalizeSerperQuery(rawValue);
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    suggestions.push({
      value,
      type: typeof item === "string" ? null : (item.type ?? null),
      relevance: typeof item === "string" ? null : (item.relevance ?? null),
    });
  }

  return {
    seedKeyword: input.query.trim(),
    normalizedQuery,
    locationCode: market.locationCode,
    gl: market.gl,
    hl: market.hl,
    suggestions,
    fetchedAt: new Date().toISOString(),
    source: "serper",
    fromCache: false,
  };
}
