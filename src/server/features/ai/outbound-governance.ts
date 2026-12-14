/**
 * Centralized Transport-Level Outbound AI Governance Boundary.
 *
 * Enforces deterministic server-side sanitization at every external LLM adapter
 * boundary (`doGenerate`, `doStream`, synthesis prompts, tool outputs, traces):
 * - Default-deny for restricted experimental Native KD scores, feature
 *   contributions, competitor HTML/evidence, restricted OPR metrics, blinded
 *   human-review identifiers/submissions, and credentials/API keys.
 * - A user setting (`allowExternalAiTransmission: true`) NEVER overrides
 *   provider licensing or experimental validation blocks.
 * - Neutralizes prompt-injection payloads embedded inside untrusted evidence.
 * - Fails closed (`OutboundAiGovernanceError`) if sanitization fails or any
 *   restricted artifact survives post-sanitization verification.
 */
import {
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelMiddleware,
} from "ai";
import {
  classifyRestrictedKeyCategory,
  clearOutboundGovernanceAuditListeners,
  emitGovernanceAuditEvent,
  normalizeFieldKey,
  type OutboundGovernanceAuditEvent,
  recordRedaction,
  REDACTED_TOKEN,
  registerOutboundGovernanceAuditListener,
  type SanitizationStats,
  scrubInlineSensitiveText,
  verifySerializedPayloadClean,
} from "./outbound-governance-rules";

export {
  clearOutboundGovernanceAuditListeners,
  registerOutboundGovernanceAuditListener,
  type OutboundGovernanceAuditEvent,
};

export class OutboundAiGovernanceError extends Error {
  readonly code = "OUTBOUND_AI_GOVERNANCE_BLOCKED";

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "OutboundAiGovernanceError";
  }
}

export type OutboundEvidenceClassification = {
  providerProvenance:
    | "native_kd_experimental"
    | "open_page_rank"
    | "serper_raw"
    | "competitor_html"
    | "blinded_human_review"
    | "billing_credential"
    | "first_party_approved";
  dataSensitivity:
    | "restricted"
    | "confidential"
    | "internal_only"
    | "safe_summary";
  validationStatus: "experimental" | "validated" | "reference";
  allowedInternalUses: readonly string[];
  externalAiTransmissionEligible: boolean;
  retentionEligible: boolean;
};

export function classifyProviderEvidence(
  provenance: OutboundEvidenceClassification["providerProvenance"],
): OutboundEvidenceClassification {
  switch (provenance) {
    case "first_party_approved":
      return {
        providerProvenance: provenance,
        dataSensitivity: "safe_summary",
        validationStatus: "reference",
        allowedInternalUses: ["operator_display", "sam_grounding"],
        externalAiTransmissionEligible: true,
        retentionEligible: true,
      };
    case "native_kd_experimental":
    case "open_page_rank":
    case "serper_raw":
    case "competitor_html":
    case "blinded_human_review":
    case "billing_credential":
      return {
        providerProvenance: provenance,
        dataSensitivity: "restricted",
        validationStatus: "experimental",
        allowedInternalUses: ["local_server_processing"],
        externalAiTransmissionEligible: false,
        retentionEligible: provenance === "native_kd_experimental",
      };
  }
}

export type SafeNativeKdAvailabilitySummary = {
  nativeKdAvailable: boolean;
  status: "experimental_unvalidated";
  validationStatus: string;
  localCalculationRequired: true;
  externalAiTransmissionEligible: false;
  engineCStatus: "inactive_blocked";
  numericKd: null;
};

export function buildSafeNativeKdAvailabilitySummary(input?: {
  available?: boolean;
  validationStatus?: string;
}): SafeNativeKdAvailabilitySummary {
  return {
    nativeKdAvailable: Boolean(input?.available),
    status: "experimental_unvalidated",
    validationStatus:
      input?.validationStatus ?? "validation_pending_human_review",
    localCalculationRequired: true,
    externalAiTransmissionEligible: false,
    engineCStatus: "inactive_blocked",
    numericKd: null,
  };
}

const RESTRICTED_KEY_FRAGMENTS = [
  "experimentalscore",
  "nativekdscore",
  "experimentalcompetitionscore",
  "featurecontributions",
  "weightedpoints",
  "missingnesssensitivity",
  "competitorbreakdown",
  "serpclickopportunitypressure",
  "pagestructure",
  "openpagerank",
  "oprscore",
  "oprglobalrank",
  "weightedreferringdomains",
  "referringdomains",
  "subdomainsopenpagerank",
  "rawhtml",
  "rawproviderpayload",
  "rawresponse",
  "blindedid",
  "blindedkey",
  "ratersubmissions",
  "reviewerratings",
  "reviewernotes",
  "blindedmapping",
  "stageaexperimental",
  "apikey",
  "xapikey",
  "credentialsciphertext",
  "secretkey",
  "accesstoken",
  "refreshtoken",
  "passwordhash",
  "privatekey",
  "expkd",
  "nativekdvalue",
  "oprvalue",
  "domainauthorityopr",
  "competitorhtml",
] as const;

function isRestrictedFieldKey(key: string): boolean {
  const norm = normalizeFieldKey(key);
  if (norm === "contributions") return true;
  return RESTRICTED_KEY_FRAGMENTS.some(
    (frag) => norm === frag || norm.endsWith(frag),
  );
}

function sanitizeJsonStringIfApplicable(
  raw: string,
  seen: WeakSet<object>,
  stats?: SanitizationStats,
): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "object" && parsed !== null) {
        return JSON.stringify(sanitizeInternal(parsed, seen, 0, stats));
      }
    } catch {
      // Not valid JSON; fall through to inline string scrubber
    }
  }
  return scrubInlineSensitiveText(raw, stats);
}

function sanitizeInternal(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
  stats?: SanitizationStats,
): unknown {
  if (depth > 24) {
    throw new OutboundAiGovernanceError(
      "Maximum outbound payload nesting depth exceeded.",
    );
  }
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return sanitizeJsonStringIfApplicable(value, seen, stats);
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value !== "object") return undefined;

  if (seen.has(value)) {
    throw new OutboundAiGovernanceError(
      "Circular reference blocked at outbound AI boundary.",
    );
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) =>
        sanitizeInternal(item, seen, depth + 1, stats),
      );
    }
    if (value instanceof Date) return value.toISOString();

    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const normKey = normalizeFieldKey(key);
      // User preference cannot override provider licensing / security blocks
      if (
        normKey === "allowexternalaitransmission" ||
        normKey === "externalaitransmissioneligible"
      ) {
        if (entry !== false) recordRedaction(stats, "policy_override_blocked");
        out[key] = false;
        continue;
      }
      if (isRestrictedFieldKey(key)) {
        if (entry !== REDACTED_TOKEN) {
          recordRedaction(stats, classifyRestrictedKeyCategory(key));
        }
        out[key] = REDACTED_TOKEN;
        continue;
      }
      out[key] = sanitizeInternal(entry, seen, depth + 1, stats);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function verifyPostSanitizationClean(
  payload: unknown,
  boundary = "outbound_verify",
): void {
  verifySerializedPayloadClean(
    payload,
    boundary,
    (message, cause) =>
      new OutboundAiGovernanceError(
        message,
        cause !== undefined ? { cause } : undefined,
      ),
  );
}

export function sanitizeOutboundAiValue<T>(value: T, boundary?: string): T;
export function sanitizeOutboundAiValue(
  value: unknown,
  boundary = "outbound_sanitize",
): unknown {
  const stats: SanitizationStats = { redactionCount: 0, categories: new Set() };
  try {
    const sanitized = sanitizeInternal(value, new WeakSet<object>(), 0, stats);
    verifyPostSanitizationClean(sanitized, boundary);
    if (stats.redactionCount > 0) {
      emitGovernanceAuditEvent({
        timestamp: new Date().toISOString(),
        action: "redacted",
        boundary,
        categories: [...stats.categories],
        redactionCount: stats.redactionCount,
      });
    }
    return sanitized;
  } catch (err) {
    const wrapped =
      err instanceof OutboundAiGovernanceError
        ? err
        : new OutboundAiGovernanceError(
            "Outbound AI payload sanitization failed; aborted transmission.",
            { cause: err },
          );
    emitGovernanceAuditEvent({
      timestamp: new Date().toISOString(),
      action: "blocked",
      boundary,
      categories:
        stats.categories.size > 0
          ? [...stats.categories, "fail_closed_error"]
          : ["fail_closed_error"],
      redactionCount: Math.max(1, stats.redactionCount),
    });
    throw wrapped;
  }
}

export function sanitizeTraceMetadata<T>(value: T): T {
  return sanitizeOutboundAiValue(value, "trace_metadata");
}

const outboundGovernanceMiddleware: LanguageModelMiddleware = {
  specificationVersion: "v3",
  transformParams: async ({ params }) => {
    const prompt = sanitizeOutboundAiValue(
      params.prompt,
      "middleware.transformParams.prompt",
    );
    const tools = params.tools
      ? sanitizeOutboundAiValue(
          params.tools,
          "middleware.transformParams.tools",
        )
      : undefined;
    const providerOptions = params.providerOptions
      ? sanitizeOutboundAiValue(
          params.providerOptions,
          "middleware.transformParams.providerOptions",
        )
      : undefined;
    return {
      ...params,
      prompt,
      ...(tools ? { tools } : {}),
      ...(providerOptions ? { providerOptions } : {}),
    };
  },
  wrapGenerate: async ({ doGenerate, params }) => {
    verifyPostSanitizationClean(
      {
        prompt: params.prompt,
        tools: params.tools,
        providerOptions: params.providerOptions,
      },
      "middleware.wrapGenerate",
    );
    return doGenerate();
  },
  wrapStream: async ({ doStream, params }) => {
    verifyPostSanitizationClean(
      {
        prompt: params.prompt,
        tools: params.tools,
        providerOptions: params.providerOptions,
      },
      "middleware.wrapStream",
    );
    return doStream();
  },
};

function isInertModelIdTestStub(model: unknown): boolean {
  if (typeof model !== "object" || model === null || Array.isArray(model)) {
    return false;
  }
  const keys = Object.keys(model);
  return (
    keys.length === 1 &&
    keys[0] === "modelId" &&
    typeof Object.getOwnPropertyDescriptor(model, "modelId")?.value === "string"
  );
}

export function wrapWithOutboundGovernance(
  model: LanguageModel,
): LanguageModel {
  if (
    typeof model === "object" &&
    model !== null &&
    model.specificationVersion === "v3"
  ) {
    return wrapLanguageModel({
      model,
      middleware: outboundGovernanceMiddleware,
    });
  }
  // Unit-test SDK mocks (`{ modelId }`) expose zero transport methods (`doGenerate`/`doStream`).
  if (isInertModelIdTestStub(model)) {
    return model;
  }
  emitGovernanceAuditEvent({
    timestamp: new Date().toISOString(),
    action: "blocked",
    boundary: "wrapWithOutboundGovernance",
    categories: ["unsupported_model_adapter"],
    redactionCount: 1,
  });
  throw new OutboundAiGovernanceError(
    "Outbound AI governance failed closed: expected a LanguageModelV3 adapter.",
  );
}
