/* eslint-disable max-lines -- keeps MCP templates, unsupported transports, JSON import/export, and redaction together */
import type {
  ExternalMcpAuthType,
  ExternalMcpPublicConnection,
  ExternalMcpTransport,
} from "./samExternalMcp";
import { getWordPressSiteUrlFromEndpoint } from "./samWordPressEndpoint";

export type McpServerTemplate = {
  id: string;
  label: string;
  description: string;
  kind: "wordpress" | "generic_mcp";
  transport: ExternalMcpTransport;
  authKind: ExternalMcpAuthType;
  wpChannel?: "read" | "write";
  endpointPlaceholder: string;
  supported: true;
};

export const MCP_SERVER_TEMPLATES: readonly McpServerTemplate[] = [
  {
    id: "wordpress_read",
    label: "WordPress (Read-only)",
    description:
      "Connect OpenSEO Companion /openseo-mcp/v1/mcp for read-only site identity, content, SEO, links, and builder inspection.",
    kind: "wordpress",
    transport: "streamable_http",
    authKind: "basic_app_password",
    wpChannel: "read",
    endpointPlaceholder: "https://example.com/wp-json/openseo-mcp/v1/mcp",
    supported: true,
  },
  {
    id: "wordpress_write",
    label: "WordPress (Draft Writes · Approval Mode)",
    description:
      "Connect OpenSEO Companion /openseo-mcp/v1/write for approval-gated draft creation, content edits, internal links, and allowlisted SEO patches.",
    kind: "wordpress",
    transport: "streamable_http",
    authKind: "basic_app_password",
    wpChannel: "write",
    endpointPlaceholder: "https://example.com/wp-json/openseo-mcp/v1/write",
    supported: true,
  },
  {
    id: "generic_streamable_http",
    label: "Generic MCP (Streamable HTTP)",
    description:
      "Connect any remote HTTPS MCP server supporting the Streamable HTTP transport.",
    kind: "generic_mcp",
    transport: "streamable_http",
    authKind: "bearer",
    endpointPlaceholder: "https://mcp.example.com/mcp",
    supported: true,
  },
  {
    id: "generic_sse",
    label: "Generic MCP (Legacy SSE)",
    description:
      "Connect a remote HTTPS MCP server using Server-Sent Events (SSE).",
    kind: "generic_mcp",
    transport: "sse",
    authKind: "api_key_header",
    endpointPlaceholder: "https://mcp.example.com/sse",
    supported: true,
  },
] as const;

export type UnsupportedMcpTransport = {
  id: string;
  label: string;
  reason: string;
};

export const UNSUPPORTED_MCP_TRANSPORTS: readonly UnsupportedMcpTransport[] = [
  {
    id: "stdio",
    label: "stdio / Local CLI subprocess",
    reason:
      "Blocked by runtime security architecture. OpenSEO never executes arbitrary local commands or installs untrusted MCP packages.",
  },
  {
    id: "local_command",
    label: "npx / uvx / docker exec commands",
    reason:
      "Local command execution is unsupported in server and Worker runtimes. Use a remote HTTPS MCP endpoint routed through the pinned egress gateway.",
  },
  {
    id: "websocket",
    label: "WebSocket (ws:// / wss://)",
    reason:
      "Not supported by the current external MCP runtime or pinned egress gateway. Use Streamable HTTP or SSE over HTTPS.",
  },
] as const;

export type ExternalMcpDerivedState =
  | "configured"
  | "disabled"
  | "connected"
  | "degraded"
  | "unauthorized"
  | "unreachable"
  | "disconnected";

export function deriveExternalMcpHealthState(
  connection: Pick<
    ExternalMcpPublicConnection,
    "status" | "healthStatus" | "healthCode" | "lastCheckedAt" | "lastSuccessAt"
  >,
  egressEnabled: boolean,
): ExternalMcpDerivedState {
  if (connection.status === "disconnected") return "disconnected";
  if (connection.healthStatus === "error") {
    const code = (connection.healthCode ?? "").toUpperCase();
    if (code === "AUTHENTICATION_FAILED" || code === "PERMISSION_DENIED") {
      return "unauthorized";
    }
    if (
      code === "CONNECTION_FAILED" ||
      code === "SERVER_UNAVAILABLE" ||
      code === "TOOL_TIMEOUT" ||
      code === "EGRESS_BLOCKED"
    ) {
      return "unreachable";
    }
    return "degraded";
  }
  if (connection.status === "disabled") {
    if (!connection.lastCheckedAt && !connection.lastSuccessAt) {
      return "configured";
    }
    return "disabled";
  }
  if (!egressEnabled) return "degraded";
  if (connection.healthStatus === "ok") return "connected";
  return "configured";
}

export type ParsedMcpImportCandidate = {
  key: string;
  name: string;
  kind: "generic_mcp" | "wordpress";
  endpointUrl: string;
  transport: ExternalMcpTransport;
  authKind: ExternalMcpAuthType;
  headerName: string | null;
  secretsStripped: boolean;
  needsCredentials: boolean;
};

export type ParsedMcpImportRejection = {
  key: string;
  reasonCode:
    | "UNSUPPORTED_TRANSPORT"
    | "HTTPS_REQUIRED"
    | "INVALID_ENTRY"
    | "MISSING_URL";
  reason: string;
};

export type ParsedMcpJsonResult = {
  ok: boolean;
  error?: string;
  candidates: ParsedMcpImportCandidate[];
  rejected: ParsedMcpImportRejection[];
};

const SECRET_HEADER_PATTERN =
  /(authorization|api[-_]?key|token|secret|cookie|password)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function detectAuthFromHeaders(headers: Record<string, unknown>): {
  authKind: ExternalMcpAuthType;
  headerName: string | null;
  secretsStripped: boolean;
  needsCredentials: boolean;
} {
  let authKind: ExternalMcpAuthType = "none";
  let headerName: string | null = null;
  let secretsStripped = false;
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = rawKey.trim();
    const val = typeof rawVal === "string" ? rawVal.trim() : "";
    if (!key) continue;
    if (key.toLowerCase() === "authorization") {
      if (val) secretsStripped = true;
      if (/^basic\s+/i.test(val)) {
        authKind = "basic_app_password";
        headerName = null;
      } else {
        authKind = "bearer";
        headerName = null;
      }
      continue;
    }
    if (SECRET_HEADER_PATTERN.test(key) && authKind === "none") {
      authKind = "api_key_header";
      headerName = /^[A-Za-z0-9-]+$/.test(key) ? key : "X-API-Key";
      if (val) secretsStripped = true;
    } else if (val && SECRET_HEADER_PATTERN.test(key)) {
      secretsStripped = true;
    }
  }
  return {
    authKind,
    headerName,
    secretsStripped,
    needsCredentials: authKind !== "none",
  };
}

function isUnsupportedEntry(
  entry: Record<string, unknown>,
  rawTransport: string,
): boolean {
  return (
    typeof entry.command === "string" ||
    Array.isArray(entry.args) ||
    rawTransport === "stdio" ||
    rawTransport === "command" ||
    rawTransport === "local" ||
    rawTransport === "ws" ||
    rawTransport === "wss" ||
    rawTransport === "websocket"
  );
}

function readCandidateUrl(entry: Record<string, unknown>): string {
  for (const key of ["url", "endpointUrl", "serverUrl"] as const) {
    if (typeof entry[key] === "string") return entry[key].trim();
  }
  return "";
}

function parseSingleServerEntry(
  key: string,
  entry: unknown,
):
  | { ok: true; candidate: ParsedMcpImportCandidate }
  | { ok: false; rejection: ParsedMcpImportRejection } {
  const safeKey = key.trim().slice(0, 120) || "unnamed";
  if (!isRecord(entry)) {
    return {
      ok: false,
      rejection: {
        key: safeKey,
        reasonCode: "INVALID_ENTRY",
        reason: "Server entry must be a JSON object.",
      },
    };
  }
  const rawTransport = (
    typeof entry.transport === "string"
      ? entry.transport
      : typeof entry.type === "string"
        ? entry.type
        : ""
  )
    .toLowerCase()
    .trim();

  if (isUnsupportedEntry(entry, rawTransport)) {
    return {
      ok: false,
      rejection: {
        key: safeKey,
        reasonCode: "UNSUPPORTED_TRANSPORT",
        reason:
          "Local command/stdio and WebSocket transports are rejected. OpenSEO never executes arbitrary local commands or installs packages.",
      },
    };
  }
  const rawUrl = readCandidateUrl(entry);
  if (!rawUrl) {
    return {
      ok: false,
      rejection: {
        key: safeKey,
        reasonCode: "MISSING_URL",
        reason: "Missing HTTPS MCP endpoint URL.",
      },
    };
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      rejection: {
        key: safeKey,
        reasonCode: "HTTPS_REQUIRED",
        reason: "Endpoint URL is invalid.",
      },
    };
  }
  if (parsedUrl.protocol === "ws:" || parsedUrl.protocol === "wss:") {
    return {
      ok: false,
      rejection: {
        key: safeKey,
        reasonCode: "UNSUPPORTED_TRANSPORT",
        reason: "WebSocket MCP transports are not supported.",
      },
    };
  }
  if (parsedUrl.protocol !== "https:") {
    return {
      ok: false,
      rejection: {
        key: safeKey,
        reasonCode: "HTTPS_REQUIRED",
        reason: "External MCP endpoints must use HTTPS.",
      },
    };
  }
  parsedUrl.username = "";
  parsedUrl.password = "";

  const cleanUrl = parsedUrl.toString();
  const isWordPress =
    entry.kind === "wordpress" ||
    getWordPressSiteUrlFromEndpoint(cleanUrl) !== null;
  const auth = detectAuthFromHeaders(
    isRecord(entry.headers) ? entry.headers : {},
  );
  const hasEmbeddedCreds =
    Boolean(entry.env) ||
    typeof entry.apiKey === "string" ||
    typeof entry.token === "string";
  const finalAuthKind: ExternalMcpAuthType =
    auth.authKind !== "none"
      ? auth.authKind
      : isWordPress
        ? "basic_app_password"
        : "none";

  return {
    ok: true,
    candidate: {
      key: safeKey,
      name: safeKey,
      kind: isWordPress ? "wordpress" : "generic_mcp",
      endpointUrl: cleanUrl,
      transport: rawTransport === "sse" ? "sse" : "streamable_http",
      authKind: finalAuthKind,
      headerName: finalAuthKind === "api_key_header" ? auth.headerName : null,
      secretsStripped: auth.secretsStripped || hasEmbeddedCreds,
      needsCredentials: finalAuthKind !== "none",
    },
  };
}

export function parseStandardMcpJsonConfig(
  rawJson: string,
): ParsedMcpJsonResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: "Paste a standard MCP JSON configuration object.",
      candidates: [],
      rejected: [],
    };
  }
  if (trimmed.length > 100_000) {
    return {
      ok: false,
      error: "Configuration JSON exceeds the 100 KB limit.",
      candidates: [],
      rejected: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      error: "Invalid JSON syntax.",
      candidates: [],
      rejected: [],
    };
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      error: "Top-level JSON value must be an object.",
      candidates: [],
      rejected: [],
    };
  }

  const serverMap = isRecord(parsed.mcpServers)
    ? parsed.mcpServers
    : isRecord(parsed.servers)
      ? parsed.servers
      : null;
  if (!serverMap) {
    return {
      ok: false,
      error:
        'Expected a standard MCP configuration containing "mcpServers" or "servers".',
      candidates: [],
      rejected: [],
    };
  }

  const candidates: ParsedMcpImportCandidate[] = [];
  const rejected: ParsedMcpImportRejection[] = [];
  for (const [key, entry] of Object.entries(serverMap)) {
    const res = parseSingleServerEntry(key, entry);
    if (res.ok) candidates.push(res.candidate);
    else rejected.push(res.rejection);
  }
  return { ok: true, candidates, rejected };
}

export function exportRedactedMcpJsonConfig(
  connections: readonly Pick<
    ExternalMcpPublicConnection,
    | "name"
    | "kind"
    | "endpointUrl"
    | "transport"
    | "authKind"
    | "headerName"
    | "costClass"
    | "maxTimeoutMs"
  >[],
): string {
  const mcpServers: Record<string, Record<string, unknown>> = {};
  const usedKeys = new Set<string>();

  for (const conn of connections) {
    let key = conn.name.trim() || "mcp-server";
    let suffix = 2;
    while (usedKeys.has(key)) {
      key = `${conn.name.trim() || "mcp-server"}-${suffix++}`;
    }
    usedKeys.add(key);

    const entry: Record<string, unknown> = {
      type: conn.transport,
      url: conn.endpointUrl,
      kind: conn.kind,
      costClass: conn.costClass,
      maxTimeoutMs: conn.maxTimeoutMs,
    };
    if (conn.authKind === "bearer") {
      entry.headers = { Authorization: "Bearer <REDACTED>" };
    } else if (conn.authKind === "basic_app_password") {
      entry.headers = { Authorization: "Basic <REDACTED>" };
    } else if (conn.authKind === "api_key_header") {
      entry.headers = {
        [conn.headerName?.trim() || "X-API-Key"]: "<REDACTED>",
      };
    }
    mcpServers[key] = entry;
  }

  return JSON.stringify(
    {
      _redacted: true,
      _note:
        "All credentials and secrets have been removed. Re-enter credentials after importing.",
      mcpServers,
    },
    null,
    2,
  );
}

export function redactSensitiveText(input: string): string {
  return input
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "$1 <REDACTED>")
    .replace(
      /(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*["']?[^\s"',}]{4,}["']?/gi,
      "$1=<REDACTED>",
    );
}
