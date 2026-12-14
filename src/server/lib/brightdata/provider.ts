/* eslint-disable eslint/max-lines */
import {
  KGR_QUERY_SEMANTICS_VERSION,
  buildAllintitleQuery,
  isCompatibleCountry,
  isCompatibleLanguage,
  type KgrStatus,
} from "@/shared/kgr";
import type {
  BrightDataConnectionTestResult,
  KgrCountFetchInput,
  KgrCountFetchResult,
  KgrCountProvider,
} from "./types";

const BRIGHTDATA_DIRECT_ENDPOINT = "https://ub.api.brightdata.com/request";
const BRIGHTDATA_API_BASE = "https://api.brightdata.com";
const REQUEST_TIMEOUT_MS = 30_000;

const ZONE_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const COUNTRY_CODE_RE = /^[a-z]{2}$/i;
const LANG_CODE_RE = /^[a-z]{2}(?:-[a-z]{2})?$/i;

/** A notification-only usage limit is NOT a hard spending cap. */
const NOTIFY_ONLY_OVERAGE_NOTE =
  "Bright Data usage-limit bust action is 'notify': a $10/mo notification limit does NOT stop paid overage — requests continue to be billed after the limit is reached. Activate only after verifying a real hard cap in the Bright Data Control Panel.";

export function redactBrightDataSecrets(
  input: unknown,
  knownSecrets: string[] = [],
): unknown {
  const sensitiveKeyRe =
    /(password|secret|token|api[_-]?key|customer|account[_-]?id|request_id|trial_id|email|authorization|cookie|session)/i;

  function walk(val: unknown, keyName = ""): unknown {
    if (val === null || val === undefined) return val;
    if (typeof val === "string") {
      let out = val;
      for (const secret of knownSecrets) {
        if (secret && out.includes(secret)) {
          out = out.split(secret).join("[REDACTED]");
        }
      }
      out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
      out = out.replace(
        /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi,
        "[REDACTED_EMAIL]",
      );
      out = out.replace(
        /\bhl_[a-f0-9]+(?:_[a-z0-9]+)?\b/gi,
        "[REDACTED_ACCOUNT]",
      );
      out = out.replace(/\btrial_[0-9]+\b/gi, "[REDACTED_TRIAL]");
      if (sensitiveKeyRe.test(keyName)) return "[REDACTED]";
      return out;
    }
    if (Array.isArray(val)) return val.map((item) => walk(item, keyName));
    if (typeof val === "object") {
      const res: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (/^hl_[a-f0-9]+$/i.test(k)) {
          res["[REDACTED_ACCOUNT_KEY]"] = walk(v, k);
        } else if (sensitiveKeyRe.test(k)) {
          res[k] = "[REDACTED]";
        } else {
          res[k] = walk(v, k);
        }
      }
      return res;
    }
    return val;
  }

  return walk(input);
}

export function buildBrightDataGoogleSearchUrl(input: {
  keyword: string;
  countryCode: string;
  languageCode: string;
}): { outboundQuery: string; targetUrl: string } {
  const outboundQuery = buildAllintitleQuery(input.keyword);
  const gl = input.countryCode.trim().toLowerCase();
  const hl = input.languageCode.trim().toLowerCase();
  // Bright Data requires `q=` first in the Google Search URL.
  const params = new URLSearchParams({
    q: outboundQuery,
    gl,
    hl,
    brd_json: "1",
  });
  return {
    outboundQuery,
    targetUrl: `https://www.google.com/search?${params.toString()}`,
  };
}

export function validateBrightDataRequestPayload(input: {
  apiKey: string;
  zone: string;
  keyword: string;
  countryCode: string;
  languageCode: string;
}):
  | { ok: true; outboundQuery: string; targetUrl: string }
  | { ok: false; reason: string } {
  if (!input.apiKey.trim()) return { ok: false, reason: "MISSING_API_KEY" };
  if (!ZONE_NAME_RE.test(input.zone.trim()))
    return { ok: false, reason: "INVALID_ZONE_NAME" };
  const trimmedKw = input.keyword.normalize("NFC").trim();
  if (!trimmedKw || trimmedKw.includes("\uFFFD")) {
    return { ok: false, reason: "INVALID_KEYWORD" };
  }
  if (!COUNTRY_CODE_RE.test(input.countryCode.trim())) {
    return { ok: false, reason: "INVALID_COUNTRY_CODE" };
  }
  if (!LANG_CODE_RE.test(input.languageCode.trim())) {
    return { ok: false, reason: "INVALID_LANGUAGE_CODE" };
  }
  const { outboundQuery, targetUrl } = buildBrightDataGoogleSearchUrl(input);
  if (!targetUrl.startsWith("https://www.google.com/search?q=")) {
    return { ok: false, reason: "Q_PARAMETER_NOT_FIRST" };
  }
  return { ok: true, outboundQuery, targetUrl };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function unwrapEnvelope(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === "string") {
    if (raw.trim() === "") return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      return unwrapEnvelope(parsed);
    } catch {
      return null;
    }
  }
  const obj = asRecord(raw);
  if (!obj) return null;
  if ("general" in obj || "organic" in obj || "input" in obj) return obj;
  if ("body" in obj) return unwrapEnvelope(obj.body);
  return null;
}

function normalizeQueryString(q: string): string {
  return q.normalize("NFC").trim().replace(/\s+/g, " ");
}

function isQueryPreserved(expectedQuery: string, actual: unknown): boolean {
  if (typeof actual !== "string") return false;
  const exp = normalizeQueryString(expectedQuery);
  const act = normalizeQueryString(actual);
  if (act.includes("\uFFFD")) return false;
  return exp === act;
}

export function parseBrightDataFullJsonResponse(input: {
  httpStatus: number;
  rawText: string;
  keyword: string;
  outboundQuery: string;
  countryCode: string;
  locationCode: number;
  languageCode: string;
  observedAt: string;
}): KgrCountFetchResult {
  const { httpStatus, rawText } = input;
  const responseBytes = rawText.length;

  if (httpStatus === 401 || httpStatus === 403) {
    return {
      status: "AUTH_REQUIRED",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: `HTTP_${httpStatus}`,
      billableLikely: false,
      nonChargeEvidence: true,
      responseBytes,
    };
  }
  if (httpStatus === 429) {
    return {
      status: "RATE_LIMITED",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "HTTP_429",
      billableLikely: false,
      nonChargeEvidence: true,
      responseBytes,
    };
  }
  if (httpStatus === 400 || httpStatus === 422) {
    return {
      status: "PROVIDER_ERROR",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: `HTTP_${httpStatus}_VALIDATION`,
      billableLikely: false,
      nonChargeEvidence:
        rawText.trim().length > 0 && !rawText.trimStart().startsWith("<"),
      responseBytes,
    };
  }
  if (httpStatus !== 200) {
    return {
      status: "PROVIDER_ERROR",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: `HTTP_${httpStatus}`,
      billableLikely: false,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  // Empty HTTP 200 body must never be coerced to 0.
  if (rawText.trim() === "") {
    return {
      status: "UNVERIFIED_COUNT",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "EMPTY_HTTP_200_BODY",
      billableLikely: true, // uncertain charge — never auto-release
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return {
      status: "UNVERIFIED_COUNT",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "MALFORMED_JSON",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  const envelope = unwrapEnvelope(parsedJson);
  if (!envelope) {
    return {
      status: "UNVERIFIED_COUNT",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "MALFORMED_RESPONSE_ENVELOPE",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  const general = asRecord(envelope.general);
  if (!general) {
    return {
      status: "UNVERIFIED_COUNT",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "MISSING_GENERAL_OBJECT",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  if (general.search_type === "light" || envelope.mode === "light_json") {
    return {
      status: "UNVERIFIED_COUNT",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "LIGHT_JSON_UNSUPPORTED",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  if (general.is_mobile === true || general.mobile === true) {
    return {
      status: "UNVERIFIED_COUNT",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "NON_DESKTOP_CONTEXT",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  const observedLang =
    typeof general.language === "string" ? general.language : null;
  if (!observedLang) {
    return {
      status: "UNVERIFIED_COUNT",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "MISSING_LANGUAGE_METADATA",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }
  if (!isCompatibleLanguage(input.languageCode, observedLang)) {
    return {
      status: "MARKET_MISMATCH",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: `LANGUAGE_MISMATCH_${observedLang}`,
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  const observedCountryCode =
    typeof general.country_code === "string" ? general.country_code : null;
  const observedCountryName =
    typeof general.country === "string" ? general.country : null;
  if (
    !isCompatibleCountry(
      input.countryCode,
      observedCountryCode,
      observedCountryName,
    )
  ) {
    return {
      status: "MARKET_MISMATCH",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "COUNTRY_MISMATCH",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  if (!isQueryPreserved(input.outboundQuery, general.query)) {
    return {
      status: "QUERY_MISMATCH",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "QUERY_REWRITTEN_OR_OPERATOR_DROPPED",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  if (
    "detected_query" in general &&
    general.detected_query !== undefined &&
    general.detected_query !== null &&
    !isQueryPreserved(input.outboundQuery, general.detected_query)
  ) {
    return {
      status: "QUERY_MISMATCH",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "DETECTED_QUERY_MISMATCH",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  if (envelope.spelling !== undefined && envelope.spelling !== null) {
    return {
      status: "QUERY_MISMATCH",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "SPELLING_CORRECTION_APPLIED",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  if (
    !("results_cnt" in general) ||
    general.results_cnt === null ||
    general.results_cnt === undefined
  ) {
    return {
      status: "MISSING_ALLINTITLE_COUNT",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "MISSING_RESULTS_CNT",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  const rawCount = general.results_cnt;
  if (
    typeof rawCount !== "number" ||
    !Number.isFinite(rawCount) ||
    !Number.isInteger(rawCount) ||
    rawCount < 0 ||
    !Number.isSafeInteger(rawCount)
  ) {
    return {
      status: "INVALID_COUNT",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "INVALID_RESULTS_CNT",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  const organic = Array.isArray(envelope.organic) ? envelope.organic : [];
  if (rawCount === 0 && organic.length > 0) {
    return {
      status: "UNVERIFIED_COUNT",
      allintitleCount: null,
      confidence: "unavailable",
      httpStatus,
      provenance: null,
      reason: "INCONSISTENT_ZERO_RESULTS_EVIDENCE",
      billableLikely: true,
      nonChargeEvidence: false,
      responseBytes,
    };
  }

  return {
    status: "AVAILABLE",
    allintitleCount: rawCount,
    confidence: "medium",
    httpStatus,
    provenance: {
      provider: "brightdata",
      outboundQuery: input.outboundQuery,
      countryCode: input.countryCode.toLowerCase(),
      locationCode: input.locationCode,
      languageCode: observedLang,
      searchEngine: "google",
      device: "desktop",
      observedAt: input.observedAt,
      confidence: "medium",
      querySemanticsVersion: KGR_QUERY_SEMANTICS_VERSION,
    },
    reason: null,
    billableLikely: true,
    nonChargeEvidence: false,
    responseBytes,
  };
}

export class BrightDataKgrCountProvider implements KgrCountProvider {
  readonly id = "brightdata" as const;
  readonly supportsAllintitle = true;
  private readonly apiKey: string;
  private readonly zone: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    apiKey: string;
    zone: string;
    fetchImpl?: typeof fetch;
  }) {
    this.apiKey = options.apiKey;
    this.zone = options.zone;
    this.fetchImpl =
      options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  async fetchAllintitleCount(
    input: KgrCountFetchInput,
  ): Promise<KgrCountFetchResult> {
    const validated = validateBrightDataRequestPayload({
      apiKey: this.apiKey,
      zone: this.zone,
      keyword: input.keyword,
      countryCode: input.countryCode,
      languageCode: input.languageCode,
    });
    if (!validated.ok) {
      return {
        status:
          validated.reason === "MISSING_API_KEY"
            ? "AUTH_REQUIRED"
            : "PROVIDER_ERROR",
        allintitleCount: null,
        confidence: "unavailable",
        httpStatus: null,
        provenance: null,
        reason: validated.reason,
        billableLikely: false,
        nonChargeEvidence: true,
        responseBytes: 0,
      };
    }

    let res: Response;
    let rawText = "";
    try {
      const fetchImpl = this.fetchImpl;
      res = await fetchImpl(BRIGHTDATA_DIRECT_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          zone: this.zone.trim(),
          url: validated.targetUrl,
          format: "raw",
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      rawText = await res.text();
    } catch (err) {
      const isTimeout =
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError");
      return {
        status: "PROVIDER_ERROR",
        allintitleCount: null,
        confidence: "unavailable",
        httpStatus: null,
        provenance: null,
        reason: isTimeout ? "REQUEST_TIMEOUT" : "TRANSPORT_ERROR",
        billableLikely: true,
        nonChargeEvidence: false,
        responseBytes: 0,
      };
    }

    return parseBrightDataFullJsonResponse({
      httpStatus: res.status,
      rawText,
      keyword: input.keyword,
      outboundQuery: validated.outboundQuery,
      countryCode: input.countryCode,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      observedAt: new Date().toISOString(),
    });
  }
}

type ParsedBrightDataZoneInfo = {
  dataFormat: string | null;
  ipsPolicy: string[];
  usageLimitBustAction: string | null;
  usageLimitValue: number | null;
  usageLimitUnit: string | null;
  usageLimitCycle: string | null;
};

/** Extracts the safe zone facts (format, IP policy, usage-limit config). */
function parseBrightDataZoneInfo(zoneData: unknown): ParsedBrightDataZoneInfo {
  const zoneInfo = asRecord(zoneData);
  const plan = zoneInfo ? asRecord(zoneInfo.plan) : null;
  const dataFormat =
    plan && typeof plan.data_format === "string" ? plan.data_format : null;
  const ipsPolicy =
    zoneInfo && Array.isArray(zoneInfo.ips)
      ? zoneInfo.ips.filter((v): v is string => typeof v === "string")
      : [];
  const usageLimit = zoneInfo ? asRecord(zoneInfo.usage_limit) : null;
  const usageLimitBustAction =
    usageLimit && typeof usageLimit.bust_action === "string"
      ? usageLimit.bust_action
      : null;
  const usageLimitValue =
    usageLimit && typeof usageLimit.value === "number"
      ? usageLimit.value
      : null;
  const usageLimitUnit =
    usageLimit && typeof usageLimit.unit === "string" ? usageLimit.unit : null;
  const usageLimitCycle =
    usageLimit && typeof usageLimit.cycle === "string"
      ? usageLimit.cycle
      : null;
  return {
    dataFormat,
    ipsPolicy,
    usageLimitBustAction,
    usageLimitValue,
    usageLimitUnit,
    usageLimitCycle,
  };
}

export async function testBrightDataAccountConnection(input: {
  apiKey: string;
  zone: string;
  fetchImpl?: typeof fetch;
}): Promise<BrightDataConnectionTestResult> {
  const checkedAt = new Date().toISOString();
  const fetchImpl = input.fetchImpl ?? fetch;
  const apiKey = input.apiKey.trim();
  const zone = input.zone.trim();

  if (!apiKey || !ZONE_NAME_RE.test(zone)) {
    return {
      ok: false,
      zone,
      zoneActive: false,
      zoneType: null,
      dataFormat: null,
      ipsPolicy: [],
      securityWarning: null,
      usageLimitBustAction: null,
      usageLimitValue: null,
      usageLimitUnit: null,
      usageLimitCycle: null,
      balanceSnapshot: null,
      reqsSerpBillableToday: null,
      paidOverageRisk: true,
      paidOverageRiskNote: null,
      message: !apiKey
        ? "Bright Data API token is required."
        : "Invalid Bright Data SERP zone name.",
      checkedAt,
    };
  }

  async function getJson(
    path: string,
  ): Promise<{ status: number; data: unknown }> {
    const res = await fetchImpl(`${BRIGHTDATA_API_BASE}${path}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });
    const txt = await res.text();
    try {
      return { status: res.status, data: JSON.parse(txt) };
    } catch {
      return { status: res.status, data: txt };
    }
  }

  try {
    const [activeZonesRes, zoneRes, balanceRes, bwRes] = await Promise.all([
      getJson("/zone/get_active_zones"),
      getJson(`/zone?zone=${encodeURIComponent(zone)}`),
      getJson("/customer/balance"),
      getJson(`/zone/bw?zone=${encodeURIComponent(zone)}`),
    ]);

    if (activeZonesRes.status === 401 || activeZonesRes.status === 403) {
      return {
        ok: false,
        zone,
        zoneActive: false,
        zoneType: null,
        dataFormat: null,
        ipsPolicy: [],
        securityWarning: null,
        usageLimitBustAction: null,
        usageLimitValue: null,
        usageLimitUnit: null,
        usageLimitCycle: null,
        balanceSnapshot: null,
        reqsSerpBillableToday: null,
        paidOverageRisk: true,
        paidOverageRiskNote: null,
        message: `Authentication failed (HTTP ${activeZonesRes.status}).`,
        checkedAt,
      };
    }

    const activeList = Array.isArray(activeZonesRes.data)
      ? activeZonesRes.data
      : [];
    const matchedZone = activeList.find(
      (z): z is { name?: string; type?: string } =>
        typeof z === "object" &&
        z !== null &&
        (z as { name?: unknown }).name === zone,
    );
    const zoneActive = Boolean(matchedZone);
    const zoneType =
      typeof matchedZone?.type === "string" ? matchedZone.type : null;

    const {
      dataFormat,
      ipsPolicy,
      usageLimitBustAction,
      usageLimitValue,
      usageLimitUnit,
      usageLimitCycle,
    } = parseBrightDataZoneInfo(zoneRes.data);

    const bal = asRecord(balanceRes.data);
    const balanceSnapshot = bal
      ? {
          balance: typeof bal.balance === "number" ? bal.balance : null,
          credit: typeof bal.credit === "number" ? bal.credit : null,
          prepayment:
            typeof bal.prepayment === "number" ? bal.prepayment : null,
          pendingCosts:
            typeof bal.pending_costs === "number" ? bal.pending_costs : null,
        }
      : null;

    // Extract sums.<zone>.back_d0.reqs_serp_billable without exposing account hash keys
    let reqsSerpBillableToday: number | null = null;
    const bwObj = asRecord(bwRes.data);
    if (bwObj) {
      for (const accountVal of Object.values(bwObj)) {
        const acctRec = asRecord(accountVal);
        const sums = acctRec ? asRecord(acctRec.sums) : null;
        const zoneSums = sums ? asRecord(sums[zone]) : null;
        const backD0 = zoneSums ? asRecord(zoneSums.back_d0) : null;
        if (backD0 && typeof backD0.reqs_serp_billable === "number") {
          reqsSerpBillableToday = backD0.reqs_serp_billable;
        }
      }
    }

    const securityWarning = ipsPolicy.includes("any")
      ? "Zone IP allowlist is set to 'any' (Direct API Bearer auth still required; restrict IPs in Bright Data Control Panel if static egress IP is available)."
      : null;
    const paidOverageRisk = usageLimitBustAction === "notify";
    const paidOverageRiskNote = paidOverageRisk
      ? NOTIFY_ONLY_OVERAGE_NOTE
      : null;

    if (zoneRes.status === 422) {
      return {
        ok: false,
        zone,
        zoneActive: false,
        zoneType,
        dataFormat,
        ipsPolicy,
        securityWarning,
        usageLimitBustAction,
        usageLimitValue,
        usageLimitUnit,
        usageLimitCycle,
        balanceSnapshot,
        reqsSerpBillableToday,
        paidOverageRisk: true,
        paidOverageRiskNote,
        message: "Bright Data account verification incomplete (HTTP 422).",
        checkedAt,
      };
    }

    const ok = zoneActive && zoneType === "serp" && dataFormat === "parsed";
    return {
      ok,
      zone,
      zoneActive,
      zoneType,
      dataFormat,
      ipsPolicy,
      securityWarning,
      usageLimitBustAction,
      usageLimitValue,
      usageLimitUnit,
      usageLimitCycle,
      balanceSnapshot,
      reqsSerpBillableToday,
      paidOverageRisk,
      paidOverageRiskNote,
      message: ok
        ? "Connected to active Bright Data SERP zone (Full JSON)."
        : !zoneActive
          ? `Zone '${zone}' is not active.`
          : `Zone '${zone}' configuration mismatch (type=${zoneType}, format=${dataFormat}).`,
      checkedAt,
    };
  } catch (err) {
    return {
      ok: false,
      zone,
      zoneActive: false,
      zoneType: null,
      dataFormat: null,
      ipsPolicy: [],
      securityWarning: null,
      usageLimitBustAction: null,
      usageLimitValue: null,
      usageLimitUnit: null,
      usageLimitCycle: null,
      balanceSnapshot: null,
      reqsSerpBillableToday: null,
      paidOverageRisk: true,
      paidOverageRiskNote: null,
      message: `Connection check failed: ${err instanceof Error ? err.message : "network error"}`,
      checkedAt,
    };
  }
}

export function mapKgrFetchStatusToNote(
  status: KgrStatus,
  reason: string | null,
): string {
  return reason ? `${status} (${reason})` : status;
}
