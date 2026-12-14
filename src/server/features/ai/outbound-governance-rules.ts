/**
 * Inline scrubbing rules, post-sanitization verification patterns, and
 * leak-free audit event emitter for the outbound AI governance boundary.
 */

export type OutboundGovernanceAuditEvent = {
  timestamp: string;
  action: "redacted" | "blocked";
  boundary: string;
  categories: string[];
  redactionCount: number;
};

export type SanitizationStats = {
  redactionCount: number;
  categories: Set<string>;
};

export const REDACTED_TOKEN = "[REDACTED_BY_OUTBOUND_AI_GOVERNANCE]";

const auditListeners = new Set<(event: OutboundGovernanceAuditEvent) => void>();

export function registerOutboundGovernanceAuditListener(
  listener: (event: OutboundGovernanceAuditEvent) => void,
): () => void {
  auditListeners.add(listener);
  return () => {
    auditListeners.delete(listener);
  };
}

export function clearOutboundGovernanceAuditListeners(): void {
  auditListeners.clear();
}

export function emitGovernanceAuditEvent(
  event: OutboundGovernanceAuditEvent,
): void {
  const safeEvent: OutboundGovernanceAuditEvent = {
    timestamp: event.timestamp,
    action: event.action,
    boundary: event.boundary,
    categories: [...new Set(event.categories)],
    redactionCount: event.redactionCount,
  };
  for (const listener of auditListeners) {
    try {
      listener(safeEvent);
    } catch {
      // Audit listeners must never interrupt or weaken enforcement.
    }
  }
  console.warn("[outbound-ai-governance]", JSON.stringify(safeEvent));
}

export function normalizeFieldKey(key: string): string {
  return key.replace(/[^a-z0-9]/gi, "").toLowerCase();
}

export function recordRedaction(
  stats: SanitizationStats | undefined,
  category: string,
  count = 1,
): void {
  if (!stats || count <= 0) return;
  stats.redactionCount += count;
  stats.categories.add(category);
}

export function classifyRestrictedKeyCategory(key: string): string {
  const norm = normalizeFieldKey(key);
  if (
    norm.includes("opr") ||
    norm.includes("openpagerank") ||
    norm.includes("referringdomains")
  ) {
    return "open_page_rank";
  }
  if (
    norm.includes("blinded") ||
    norm.includes("rater") ||
    norm.includes("reviewer")
  ) {
    return "blinded_human_review";
  }
  if (
    norm.includes("api") ||
    norm.includes("secret") ||
    norm.includes("token") ||
    norm.includes("password") ||
    norm.includes("privatekey") ||
    norm.includes("credential")
  ) {
    return "credentials";
  }
  if (
    norm.includes("html") ||
    norm.includes("rawprovider") ||
    norm.includes("rawresponse") ||
    norm.includes("pagestructure") ||
    norm.includes("competitor")
  ) {
    return "raw_provider_or_html";
  }
  return "native_kd_experimental";
}

function findQuotedEnd(text: string, valStart: number): number {
  const quote = text[valStart];
  let i = valStart + 1;
  while (i < text.length) {
    if (text[i] === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (text[i] === quote) return i + 1;
    i += 1;
  }
  return -1;
}

function findBracketedEnd(text: string, valStart: number): number {
  const stack: string[] = [text[valStart] === "{" ? "}" : "]"];
  let inStr: string | null = null;
  let i = valStart + 1;
  while (i < text.length && stack.length > 0) {
    const ch = text[i];
    if (inStr && ch === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (inStr) {
      if (ch === inStr) inStr = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") inStr = ch;
    else if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === stack[stack.length - 1]) stack.pop();
    i += 1;
  }
  return stack.length === 0 ? i : -1;
}

function findStructuredValueEnd(text: string, valStart: number): number | null {
  const first = text[valStart];
  if (first === '"' || first === "'") {
    const end = findQuotedEnd(text, valStart);
    if (end === -1) return null;
    const inner = text.slice(valStart + 1, end - 1);
    return inner === REDACTED_TOKEN || inner === "[REDACTED_SECRET]"
      ? null
      : end;
  }
  if (first === "{" || first === "[") {
    const end = findBracketedEnd(text, valStart);
    return end === -1 ? null : end;
  }
  const scalar = text
    .slice(valStart)
    .match(/^(?:-?\d+(?:\.\d+)?|null|true|false)/i);
  return scalar ? valStart + scalar[0].length : null;
}

function redactInlineStructuredKeyValues(
  text: string,
  keyPattern: string,
  category: string,
  stats?: SanitizationStats,
): string {
  const headerRe = new RegExp(
    `(["']?(?:${keyPattern})["']?\\s*[:=]\\s*)`,
    "gi",
  );
  let out = "";
  let cursor = 0;
  for (const match of text.matchAll(headerRe)) {
    const start = match.index ?? 0;
    if (start < cursor) continue;
    const valStart = start + match[0].length;
    if (valStart >= text.length) break;
    const valEnd = findStructuredValueEnd(text, valStart);
    if (valEnd === null) continue;
    out += text.slice(cursor, valStart) + `"${REDACTED_TOKEN}"`;
    cursor = valEnd;
    recordRedaction(stats, category);
  }
  return out + text.slice(cursor);
}

const STRUCTURED_INLINE_GROUPS: ReadonlyArray<{
  keys: string;
  category: string;
}> = [
  {
    keys: "competitor_html|rawHtml|rawProviderPayload|rawResponse|pageStructure",
    category: "raw_provider_or_html",
  },
  {
    keys: "raterSubmissions|blindedId|blindedKey|blindedMapping",
    category: "blinded_human_review",
  },
  {
    keys: "open_page_rank|oprScore|oprGlobalRank|weightedReferringDomains|referring_domains|subdomainsOpenPageRank|domainAuthorityOpr|opr_value",
    category: "open_page_rank",
  },
  {
    keys: "experimentalScore|experimentalCompetitionScore|nativeKdScore|featureContributions|contributions|weightedPoints|missingnessSensitivity|competitorBreakdown|serpClickOpportunityPressure|exp_kd|native_kd_value",
    category: "native_kd_experimental",
  },
];

export function scrubInlineSensitiveText(
  text: string,
  stats?: SanitizationStats,
): string {
  let cleaned = text;
  const apply = (regex: RegExp, replacement: string, category: string) => {
    let matches = 0;
    cleaned = cleaned.replace(regex, () => {
      matches += 1;
      return replacement;
    });
    recordRedaction(stats, category, matches);
  };

  apply(
    /(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+instructions?/gi,
    "[NEUTRALIZED_UNTRUSTED_DIRECTIVE]",
    "prompt_injection",
  );
  apply(/<\|im_(?:start|end)\|>/gi, "[NEUTRALIZED_TOKEN]", "prompt_injection");
  apply(
    /(?:^|\n)\s*(?:###\s*)?(?:system|developer)\s*:/gi,
    "\n[untrusted-label]:",
    "prompt_injection",
  );
  apply(
    /\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi,
    "Bearer [REDACTED_TOKEN]",
    "credentials",
  );
  apply(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_API_KEY]", "credentials");

  cleaned = cleaned.replace(
    /(["']?(?:x-api-key|api[_-]?key|credentialsCiphertext|secret[_-]?key|access[_-]?token)["']?\s*[:=]\s*["']?)(?!\[REDACTED)([^\s"',}]{6,})/gi,
    (_m, prefix: string) => {
      recordRedaction(stats, "credentials");
      return `${prefix}[REDACTED_SECRET]`;
    },
  );
  cleaned = cleaned.replace(
    /(["']?(?:allowExternalAiTransmission|externalAiTransmissionEligible)["']?\s*[:=]\s*)true/gi,
    (_m, prefix: string) => {
      recordRedaction(stats, "policy_override_blocked");
      return `${prefix}false`;
    },
  );

  for (const group of STRUCTURED_INLINE_GROUPS) {
    cleaned = redactInlineStructuredKeyValues(
      cleaned,
      group.keys,
      group.category,
      stats,
    );
  }

  apply(
    /\b(?:KW|STA)-\d{2,6}\b/gi,
    "[REDACTED_BLINDED_ID]",
    "blinded_human_review",
  );
  apply(
    /\braterSubmissions\b/gi,
    "[REDACTED_REVIEW_FIELD]",
    "blinded_human_review",
  );
  apply(/\breviewer_[12]\b/gi, "[REDACTED_REVIEWER]", "blinded_human_review");
  return cleaned;
}

const POST_SANITIZATION_CHECKS: ReadonlyArray<{
  category: string;
  pattern: RegExp;
}> = [
  { category: "credentials", pattern: /\bsk-[A-Za-z0-9_-]{8,}\b/ },
  { category: "credentials", pattern: /\bBearer\s+[A-Za-z0-9._-]{8,}\b/i },
  { category: "blinded_human_review", pattern: /\b(?:KW|STA)-\d{2,6}\b/i },
  { category: "blinded_human_review", pattern: /\breviewer_[12]\b/i },
  { category: "blinded_human_review", pattern: /\braterSubmissions\b/i },
  {
    category: "native_kd_experimental",
    pattern:
      /(?:\\?["'])?(?:experimentalScore|experimentalCompetitionScore|nativeKdScore|featureContributions|weightedPoints|serpClickOpportunityPressure|exp_kd|native_kd_value)(?:\\?["'])?\s*[:=]\s*(?!\\?["']\[REDACTED)(?:-?\d|\[|\{|true\b|null\b|\\?["'])/i,
  },
  {
    category: "open_page_rank",
    pattern:
      /(?:\\?["'])?(?:open_page_rank|oprScore|oprGlobalRank|weightedReferringDomains|referring_domains|subdomainsOpenPageRank|domainAuthorityOpr|opr_value)(?:\\?["'])?\s*[:=]\s*(?!\\?["']\[REDACTED)(?:-?\d|\[|\{|true\b|null\b|\\?["'])/i,
  },
  {
    category: "blinded_human_review",
    pattern:
      /(?:\\?["'])?(?:blindedId|blindedKey|blindedMapping)(?:\\?["'])?\s*[:=]\s*(?!\\?["']\[REDACTED)(?:-?\d|\[|\{|\\?["'])/i,
  },
  {
    category: "raw_provider_or_html",
    pattern:
      /(?:\\?["'])?(?:competitor_html|rawHtml|rawProviderPayload|rawResponse)(?:\\?["'])?\s*[:=]\s*(?!\\?["']\[REDACTED)(?:\[|\{|\\?["'])/i,
  },
];

export function verifySerializedPayloadClean(
  payload: unknown,
  boundary: string,
  createError: (message: string, cause?: unknown) => Error,
): void {
  let serialized = "";
  try {
    serialized = JSON.stringify(payload) ?? "";
  } catch (err) {
    emitGovernanceAuditEvent({
      timestamp: new Date().toISOString(),
      action: "blocked",
      boundary,
      categories: ["serialization_error"],
      redactionCount: 1,
    });
    throw createError(
      "Failed to serialize outbound AI payload for verification.",
      err,
    );
  }
  for (const check of POST_SANITIZATION_CHECKS) {
    if (check.pattern.test(serialized)) {
      emitGovernanceAuditEvent({
        timestamp: new Date().toISOString(),
        action: "blocked",
        boundary,
        categories: [check.category],
        redactionCount: 1,
      });
      throw createError(
        `Post-sanitization verification failed against prohibited pattern (${check.category}).`,
      );
    }
  }
}
