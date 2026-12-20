/**
 * Market-Level KD Runtime Isolation Guard.
 *
 * Runtime enforcement for the OPR-independent, tenant-independent market-level
 * Native SERP v1 evaluation path: rejects authority/tenant/personalization
 * fields anywhere in the payload, rejects non-`serp_only` authority modes and
 * unauthorized paid fallbacks, calls ONLY
 * `evaluateMarketLevelNativeSerpV1` (never Candidate B), verifies Engine C
 * post-conditions, and projects a safe public/SAM payload that never exposes
 * experimental scores as validated KD.
 */
import {
  evaluateMarketLevelNativeSerpV1,
  marketLevelSerpV1InputSchema,
  type MarketLevelSerpV1Input,
} from "./stage-a-native-kd-models";
import { MARKET_LEVEL_KD_ENGINE_C_PIN } from "./market-level-kd-contract";

export class MarketKdIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketKdIsolationError";
  }
}

/**
 * Authority, provider-metric, and tenant fields that must never influence or
 * accompany a market-level evaluation: OPR/authority metrics, third-party KD
 * surrogates, and any project/user/domain/GSC personalization context.
 */
export const FORBIDDEN_MARKET_KD_AUTHORITY_FIELDS = new Set<string>([
  "opr",
  "oprScore",
  "oprAsOf",
  "oprDerivedUseAuthorized",
  "oprDomainStrength01",
  "globalRankResidual01",
  "inlinkRank",
  "domainInlinkRank",
  "refDomains",
  "serankingAuthority",
  "mangoolsKd",
  "projectId",
  "organizationId",
  "userId",
  "targetDomain",
  "domainOwnership",
  "gscProperty",
  "projectRankingHistory",
]);

function isUnknownArray(value: object): value is unknown[] {
  return Array.isArray(value);
}

function isPlainRecord(value: object): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof RegExp) &&
    !(value instanceof Map) &&
    !(value instanceof Set)
  );
}

function isUnknownMap(value: object): value is Map<unknown, unknown> {
  return value instanceof Map;
}

function isUnknownSet(value: object): value is Set<unknown> {
  return value instanceof Set;
}

function throwForbiddenField(field: string, path: string): never {
  throw new MarketKdIsolationError(
    `Forbidden market-level KD field "${field}" found at ${path}; authority/tenant/personalization inputs are rejected.`,
  );
}

function scanForForbiddenFields(
  node: unknown,
  seen: Set<unknown>,
  path: string,
  depth: number,
): void {
  if (
    depth > 8 ||
    typeof node !== "object" ||
    node === null ||
    seen.has(node)
  ) {
    return;
  }
  seen.add(node);
  if (isUnknownMap(node)) {
    for (const [key, value] of node) {
      if (
        typeof key === "string" &&
        FORBIDDEN_MARKET_KD_AUTHORITY_FIELDS.has(key)
      ) {
        throwForbiddenField(key, `${path}{map}.${key}`);
      }
      scanForForbiddenFields(value, seen, `${path}{map}.`, depth + 1);
    }
    return;
  }
  if (isUnknownSet(node)) {
    for (const value of node) {
      scanForForbiddenFields(value, seen, `${path}{set}.`, depth + 1);
    }
    return;
  }
  if (isUnknownArray(node)) {
    node.forEach((child, index) => {
      scanForForbiddenFields(child, seen, `${path}[${index}].`, depth + 1);
    });
    return;
  }
  if (!isPlainRecord(node)) return;
  for (const [key, value] of Object.entries(node)) {
    if (FORBIDDEN_MARKET_KD_AUTHORITY_FIELDS.has(key)) {
      throwForbiddenField(key, `${path}${key}`);
    }
    scanForForbiddenFields(value, seen, `${path}${key}.`, depth + 1);
  }
}

/**
 * Recursively scan a payload (objects, arrays, Maps, Sets) and throw
 * `MarketKdIsolationError` if any forbidden authority/tenant field is present
 * at any depth. Cycle-safe and depth-bounded.
 */
export function assertNoForbiddenMarketKdFields(payload: unknown): void {
  scanForForbiddenFields(payload, new Set<unknown>(), "$.", 0);
}

export type MarketLevelNativeSerpGuardContext = {
  authorityMode: string;
  paidFallbackRequested?: boolean;
  explicitBudgetAuthorized?: boolean;
  confirmQuotaSpend?: boolean;
};

function verifyMarketLevelPostConditions(
  result: ReturnType<typeof evaluateMarketLevelNativeSerpV1>,
): void {
  if (!result.oprIndependent || !result.projectIndependent) {
    throw new MarketKdIsolationError(
      "Market-level evaluation lost OPR/project independence.",
    );
  }
  if (result.isValidatedKd) {
    throw new MarketKdIsolationError(
      "Market-level evaluation must never be marked as validated KD.",
    );
  }
  if (
    result.engineCState.status !== "inactive_blocked" ||
    result.engineCState.activationAllowed ||
    result.engineCState.numericKd !== null
  ) {
    throw new MarketKdIsolationError(
      "Engine C activation gate violated: engine must stay inactive_blocked with numericKd null.",
    );
  }
}

/**
 * Run the OPR-independent market-level Native SERP v1 evaluation under the
 * runtime isolation guard. Rejects non-`serp_only` authority modes, paid
 * fallbacks without explicit budget authorization + quota confirmation, and
 * any forbidden authority/tenant field anywhere in the payload. Calls ONLY
 * `evaluateMarketLevelNativeSerpV1` — never `scoreCandidateBComponents` and
 * never `evaluateStageANativeKdCandidates`.
 */
export function runMarketLevelNativeSerpV1Guarded(
  rawInput: unknown,
  guardContext: MarketLevelNativeSerpGuardContext,
): ReturnType<typeof evaluateMarketLevelNativeSerpV1> {
  if (guardContext.authorityMode !== "serp_only") {
    throw new MarketKdIsolationError(
      `Market-level Native SERP v1 requires authorityMode "serp_only" (received "${guardContext.authorityMode}").`,
    );
  }
  if (
    guardContext.paidFallbackRequested === true &&
    (guardContext.explicitBudgetAuthorized !== true ||
      guardContext.confirmQuotaSpend !== true)
  ) {
    throw new MarketKdIsolationError(
      "Paid fallback requested without explicit budget authorization and quota spend confirmation.",
    );
  }
  assertNoForbiddenMarketKdFields(rawInput);
  const parsed: MarketLevelSerpV1Input =
    marketLevelSerpV1InputSchema.parse(rawInput);
  const result = evaluateMarketLevelNativeSerpV1(parsed);
  verifyMarketLevelPostConditions(result);
  return result;
}

export type MarketKdPublicPayloadContext = {
  audience: "internal_api" | "internal_ui" | "sam" | "external_ai";
};

export type SafeMarketKdPublicPayload = {
  construct: "general_market_level_competition";
  isRankingProbability: false;
  keyword: string;
  locationCode: 2818 | 2682;
  languageCode: "ar" | "en";
  modelVersion: string;
  numericKd: null;
  difficultyCategory: null;
  isValidatedKd: false;
  validationStatus: "inactive_blocked_pending_validation";
  externalAiTransmissionEligible: false;
  engineCState: typeof MARKET_LEVEL_KD_ENGINE_C_PIN;
  abstained: boolean;
  abstentionReason: string | null;
  evidenceConfidence01: number;
  experimentalCompetitionScore: number | null;
  experimentalScoreIsNotValidatedKd: true;
  rawSerpPayloadIncluded: false;
  rawPagePayloadIncluded: false;
};

/**
 * Project a safe API/UI/SAM-facing payload. The experimental competition score
 * is never surfaced as validated KD (`numericKd` stays null), external AI
 * audiences never receive the numeric experimental score, and raw SERP/page
 * payloads are never included for any audience.
 */
export function projectSafeMarketKdPublicPayload(
  result: ReturnType<typeof evaluateMarketLevelNativeSerpV1>,
  context: MarketKdPublicPayloadContext,
): SafeMarketKdPublicPayload {
  return {
    construct: "general_market_level_competition",
    isRankingProbability: false,
    keyword: result.keyword,
    locationCode: result.locationCode,
    languageCode: result.languageCode,
    modelVersion: result.version,
    numericKd: null,
    difficultyCategory: null,
    isValidatedKd: false,
    validationStatus: "inactive_blocked_pending_validation",
    externalAiTransmissionEligible: false,
    engineCState: MARKET_LEVEL_KD_ENGINE_C_PIN,
    abstained: result.abstained,
    abstentionReason: result.abstentionReason,
    evidenceConfidence01: result.evidenceConfidence01,
    experimentalCompetitionScore:
      context.audience === "external_ai" ? null : result.score,
    experimentalScoreIsNotValidatedKd: true,
    rawSerpPayloadIncluded: false,
    rawPagePayloadIncluded: false,
  };
}
