/**
 * Pure request validation helpers for the SE Ranking Phase 4C pilot guard:
 * URL extraction, endpoint classification, query/body shape checks, and exact
 * target-batch matching. Every helper returns a stable block reason string
 * (never throws) so the guard can record a sanitized pre-dispatch trace entry.
 */
import {
  SERANKING_PILOT_HTTP_LIMITS,
  type SeRankingPilotEndpointKind,
} from "./pilot-guard-types";

export function isRecordLike(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function extractUrl(input: Parameters<typeof fetch>[0]): URL | null {
  try {
    if (typeof input === "string") return new URL(input);
    if (input instanceof URL) return new URL(input.href);
    return new URL(input.url);
  } catch {
    return null;
  }
}

export function classifyEndpointKind(
  pathname: string,
): SeRankingPilotEndpointKind {
  if (pathname === "/v1/account/subscription") return "account_subscription";
  if (pathname === "/v1/backlinks/authority") return "backlinks_authority";
  if (pathname === "/v1/backlinks/refdomains/count") {
    return "backlinks_refdomains_count";
  }
  return "disallowed";
}

export function isAllowedPostQuery(url: URL): boolean {
  if (url.search === "") return true;
  const entries = [...url.searchParams.entries()];
  return (
    entries.length === 1 &&
    entries[0][0] === "output" &&
    entries[0][1] === "json"
  );
}

export function targetsMatchExpected(
  actual: unknown,
  expectedTargets: readonly string[],
): string | null {
  if (!Array.isArray(actual)) return "pilot_body_target_not_array";
  if (actual.length === 0) return "pilot_body_target_empty";
  if (actual.length > SERANKING_PILOT_HTTP_LIMITS.maxTargetsPerBatch) {
    return "pilot_body_target_exceeds_batch_cap";
  }
  if (actual.length !== expectedTargets.length) {
    return "pilot_body_target_count_mismatch";
  }
  for (let i = 0; i < expectedTargets.length; i += 1) {
    if (actual[i] !== expectedTargets[i]) {
      return "pilot_body_target_mismatch";
    }
  }
  return null;
}

export function parseJsonBody(
  rawBody: Parameters<typeof fetch>[1] extends infer I
    ? I extends { body?: infer B }
      ? B
      : unknown
    : unknown,
): Record<string, unknown> | string {
  if (typeof rawBody !== "string" || rawBody.trim().length === 0) {
    return "pilot_body_missing_or_not_string";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return "pilot_body_invalid_json";
  }
  if (!isRecordLike(parsed)) return "pilot_body_not_object";
  return parsed;
}

export function validatePostPayload(
  endpointKind: "backlinks_authority" | "backlinks_refdomains_count",
  rawBody: unknown,
  expectedTargets: readonly string[],
): string | null {
  const parsed = parseJsonBody(
    typeof rawBody === "string" ? rawBody : undefined,
  );
  if (typeof parsed === "string") return parsed;

  const keys = Object.keys(parsed);
  if (endpointKind === "backlinks_authority") {
    if ("mode" in parsed) return "pilot_authority_mode_param_forbidden";
    if (keys.length !== 1 || keys[0] !== "target") {
      return "pilot_authority_unexpected_body_keys";
    }
    return targetsMatchExpected(parsed.target, expectedTargets);
  }

  if (keys.length !== 2 || !("target" in parsed) || !("mode" in parsed)) {
    return "pilot_refdomains_unexpected_body_keys";
  }
  if (parsed.mode !== "url") return "pilot_refdomains_mode_must_be_url";
  return targetsMatchExpected(parsed.target, expectedTargets);
}
