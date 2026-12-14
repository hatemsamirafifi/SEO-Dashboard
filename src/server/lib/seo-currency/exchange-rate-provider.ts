import { z } from "zod";
import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import { isSupportedCurrencyCode } from "./market-currency-registry";

/**
 * Documented FREE exchange-rate providers for the independent SEO currency
 * engine. Strict safety model: a single attempt, an `AbortSignal` timeout,
 * ZERO automatic retries, ZERO automatic fallback between providers and
 * ZERO fabricated rates. Live network fetches are gated by the
 * `SEO_CURRENCY_LIVE_FETCH_ENABLED` kill switch (default `false`; only
 * `"true"`/`"1"` enables them) and fail closed entirely in browser E2E mode.
 * A test-injected `fetchFn` bypasses the kill switch (so offline tests can
 * exercise the parser) but never bypasses the E2E fail-closed gate.
 */

const SEO_CURRENCY_LIVE_FETCH_ENV = "SEO_CURRENCY_LIVE_FETCH_ENABLED";
const DEFAULT_TIMEOUT_MS = 10_000;

export type ExchangeRateProviderId = "fawazahmed0_exchange_api" | "open_er_api";

export const EXCHANGE_RATE_PROVIDER_IDS = [
  "fawazahmed0_exchange_api",
  "open_er_api",
] as const satisfies readonly ExchangeRateProviderId[];

export const DEFAULT_EXCHANGE_RATE_PROVIDER: ExchangeRateProviderId =
  "fawazahmed0_exchange_api";

export type ExchangeRateProviderMetadata = {
  id: ExchangeRateProviderId;
  label: string;
  termsSummary: string;
  attributionRequired: boolean;
  attributionLabel: string | null;
  attributionUrl: string | null;
};

export const EXCHANGE_RATE_PROVIDERS: Readonly<
  Record<ExchangeRateProviderId, ExchangeRateProviderMetadata>
> = {
  fawazahmed0_exchange_api: {
    id: "fawazahmed0_exchange_api",
    label: "fawazahmed0/exchange-api (CC0)",
    termsSummary:
      "Data released under CC0 1.0 Universal; no API key; attribution not required.",
    attributionRequired: false,
    attributionLabel: null,
    attributionUrl: null,
  },
  open_er_api: {
    id: "open_er_api",
    label: "open.er-api.com (ExchangeRate-API Open Access)",
    termsSummary:
      "ExchangeRate-API Open Access (free tier); no API key; visible attribution required.",
    attributionRequired: true,
    attributionLabel: "Rates By Exchange Rate API",
    attributionUrl: "https://www.exchangerate-api.com",
  },
};

/** One fetched + validated FX snapshot. `rateTimestamp` is the upstream
 *  publication time as an ISO string; `fetchedAt` is our fetch time. */
export type ExchangeRateSnapshot = {
  provider: ExchangeRateProviderId;
  baseCurrency: string;
  /** Upper-case target currency → strictly positive finite rate. */
  rates: Record<string, number>;
  rateTimestamp: string;
  fetchedAt: string;
};

export function isExchangeRateProviderId(
  value: string,
): value is ExchangeRateProviderId {
  return (EXCHANGE_RATE_PROVIDER_IDS as readonly string[]).includes(value);
}

function providerFetchUrl(
  providerId: ExchangeRateProviderId,
  baseCurrency: string,
): string {
  if (providerId === "open_er_api") {
    return `https://open.er-api.com/v6/latest/${baseCurrency.toUpperCase()}`;
  }
  return `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${baseCurrency.toLowerCase()}.json`;
}

/** Kill switch reader: only the exact values `"true"` / `"1"` allow live
 *  fetches (default: disabled). Never fabricates an enabled state. */
export async function isSeoCurrencyLiveFetchEnabled(): Promise<boolean> {
  try {
    const value = await getOptionalEnvValue(SEO_CURRENCY_LIVE_FETCH_ENV);
    return value === "true" || value === "1";
  } catch {
    return false;
  }
}

async function fetchJson(
  url: string,
  signal: AbortSignal,
  fetchFn: typeof fetch,
): Promise<unknown> {
  const response = await fetchFn(url, {
    method: "GET",
    signal,
    headers: { accept: "application/json" },
  });
  if (!response.ok) return null;
  return response.json();
}

const fawazahmed0ResponseSchema = z
  .object({ date: z.string().min(4).max(40) })
  .passthrough();

const openErResponseSchema = z.object({
  result: z.literal("success"),
  base_code: z.string().min(3).max(8),
  time_last_update_utc: z.string().min(4).max(64),
  rates: z.record(z.string(), z.unknown()),
});

const rateMapSchema = z.record(z.string(), z.unknown());

function isoOrNow(value: string | null, now: Date): string {
  if (value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return now.toISOString();
}

/** Keeps ONLY finite, strictly positive numeric entries (upper-case codes);
 *  a single junk value (null, string, NaN) never poisons the whole payload. */
export function sanitizeExchangeRates(
  raw: Record<string, unknown>,
): Record<string, number> {
  const rates: Record<string, number> = {};
  for (const [code, value] of Object.entries(raw)) {
    const normalized = code.trim().toUpperCase();
    if (normalized.length !== 3) continue;
    if (typeof value !== "number") continue;
    if (!Number.isFinite(value) || value <= 0) continue;
    rates[normalized] = value;
  }
  return rates;
}

function parseFawazahmed0Snapshot(
  payload: unknown,
  baseCurrency: string,
  providerId: ExchangeRateProviderId,
  now: Date,
): ExchangeRateSnapshot | null {
  const parsed = fawazahmed0ResponseSchema.safeParse(payload);
  if (!parsed.success) return null;
  const baseKey = baseCurrency.toLowerCase();
  const rawRates = rateMapSchema.safeParse(parsed.data[baseKey]);
  if (!rawRates.success) return null;
  const rates = sanitizeExchangeRates(rawRates.data);
  if (Object.keys(rates).length === 0) return null;
  return {
    provider: providerId,
    baseCurrency: baseCurrency.toUpperCase(),
    rates,
    rateTimestamp: isoOrNow(parsed.data.date.trim(), now),
    fetchedAt: now.toISOString(),
  };
}

function parseOpenErSnapshot(
  payload: unknown,
  baseCurrency: string,
  providerId: ExchangeRateProviderId,
  now: Date,
): ExchangeRateSnapshot | null {
  const parsed = openErResponseSchema.safeParse(payload);
  if (!parsed.success) return null;
  if (parsed.data.base_code.toUpperCase() !== baseCurrency.toUpperCase())
    return null;
  const rates = sanitizeExchangeRates(parsed.data.rates);
  if (Object.keys(rates).length === 0) return null;
  return {
    provider: providerId,
    baseCurrency: baseCurrency.toUpperCase(),
    rates,
    rateTimestamp: isoOrNow(parsed.data.time_last_update_utc, now),
    fetchedAt: now.toISOString(),
  };
}

export type FetchExchangeRateSnapshotInput = {
  providerId?: ExchangeRateProviderId;
  baseCurrency: string;
  /** Test-only injected transport; bypasses the kill switch, never the E2E gate. */
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  now?: Date;
};

/** Fetches ONE snapshot from ONE provider with strict gating and single-attempt
 *  semantics. Returns `null` (never throws) on any gate/validation/network
 *  failure — callers keep serving cache-only or original values, fail closed. */
export async function fetchExchangeRateSnapshot(
  input: FetchExchangeRateSnapshotInput,
): Promise<ExchangeRateSnapshot | null> {
  // Fail closed in browser E2E mode — even for injected test transports.
  if (import.meta.env.VITE_E2E_KEYWORD_FIXTURES === "1") return null;
  const providerId = input.providerId ?? DEFAULT_EXCHANGE_RATE_PROVIDER;
  const fetchFn = input.fetchFn;
  // A test-injected transport is the only path past the kill switch (so
  // offline tests can exercise the parser); production always requires the
  // explicit env flag. The E2E gate above wins in every case.
  if (!fetchFn && !(await isSeoCurrencyLiveFetchEnabled())) return null;
  const baseCurrency = input.baseCurrency.trim().toUpperCase();
  if (
    !/^[A-Z]{3}$/.test(baseCurrency) ||
    !isSupportedCurrencyCode(baseCurrency)
  ) {
    return null;
  }
  const now = input.now ?? new Date();
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const response = AbortSignal.timeout(timeoutMs);
    const payload = await fetchJson(
      providerFetchUrl(providerId, baseCurrency),
      response,
      fetchFn ?? fetch,
    );
    if (payload === null || payload === undefined) return null;
    return providerId === "open_er_api"
      ? parseOpenErSnapshot(payload, baseCurrency, providerId, now)
      : parseFawazahmed0Snapshot(payload, baseCurrency, providerId, now);
  } catch {
    // Single attempt, zero retries, zero fallback, zero fabricated rates.
    return null;
  }
}
