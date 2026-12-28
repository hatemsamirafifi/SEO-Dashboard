import {
  externalMcpServerConfigSchema,
  toExternalMcpPublic,
  type ExternalMcpServerConfig,
  type ExternalMcpServerPublic,
  type SaveExternalMcpServerInput,
} from "@/shared/samExternalMcp";
import {
  decryptCredentialMap,
  encryptCredentialMap,
} from "@/server/features/ai/credentialCrypto";
import { normalizeAndValidateStartUrl } from "@/server/lib/audit/url-policy";

export interface SamExternalMcpKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

const memoryBacking = new Map<string, string>();
const memoryKv: SamExternalMcpKv = {
  get: (key) => Promise.resolve(memoryBacking.get(key) ?? null),
  put: (key, value) => {
    memoryBacking.set(key, value);
    return Promise.resolve();
  },
  delete: (key) => {
    memoryBacking.delete(key);
    return Promise.resolve();
  },
};

export function resetExternalMcpMemoryStoreForTests(): void {
  memoryBacking.clear();
}

const kvKeyForOrg = (organizationId: string) =>
  `sam3:external_mcp:${organizationId}`;

function resolveKv(env?: { KV?: SamExternalMcpKv }): SamExternalMcpKv {
  return env?.KV ?? memoryKv;
}

async function readOrgConfigs(
  organizationId: string,
  env?: { KV?: SamExternalMcpKv },
): Promise<ExternalMcpServerConfig[]> {
  const raw = await resolveKv(env).get(kvKeyForOrg(organizationId));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const results: ExternalMcpServerConfig[] = [];
    for (const item of parsed) {
      const checked = externalMcpServerConfigSchema.safeParse(item);
      if (checked.success && checked.data.organizationId === organizationId) {
        results.push(checked.data);
      }
    }
    return results;
  } catch {
    return [];
  }
}

async function writeOrgConfigs(
  organizationId: string,
  configs: ExternalMcpServerConfig[],
  env?: { KV?: SamExternalMcpKv },
): Promise<void> {
  await resolveKv(env).put(
    kvKeyForOrg(organizationId),
    JSON.stringify(configs),
  );
}

export async function listExternalMcpServerConfigs(
  organizationId: string,
  env?: { KV?: SamExternalMcpKv },
): Promise<ExternalMcpServerConfig[]> {
  return readOrgConfigs(organizationId, env);
}

export async function listExternalMcpServersPublic(
  organizationId: string,
  env?: { KV?: SamExternalMcpKv },
): Promise<ExternalMcpServerPublic[]> {
  const configs = await readOrgConfigs(organizationId, env);
  return configs.map(toExternalMcpPublic);
}

export async function saveExternalMcpServerConfig(input: {
  organizationId: string;
  server: SaveExternalMcpServerInput;
  env?: { KV?: SamExternalMcpKv };
  expectedUpdatedAt?: string;
  validateEndpoint?: (url: string) => Promise<string>;
}): Promise<ExternalMcpServerPublic> {
  const validate = input.validateEndpoint ?? normalizeAndValidateStartUrl;
  const safeEndpointUrl = await validate(input.server.endpointUrl);

  const configs = await readOrgConfigs(input.organizationId, input.env);
  const existingIndex = input.server.id
    ? configs.findIndex((item) => item.id === input.server.id)
    : -1;
  const existing = existingIndex >= 0 ? configs[existingIndex] : undefined;
  if (
    existing &&
    input.expectedUpdatedAt !== undefined &&
    existing.updatedAt !== input.expectedUpdatedAt
  ) {
    throw new Error(
      "Conflict: external MCP server config was modified concurrently. Reload and retry.",
    );
  }
  const now = new Date().toISOString();

  let credentialCiphertext = existing?.credentialCiphertext ?? null;
  if (input.server.credential !== undefined) {
    credentialCiphertext =
      input.server.credential && input.server.credential.trim().length > 0
        ? await encryptCredentialMap({
            external_mcp: input.server.credential.trim(),
          })
        : null;
  }

  const next: ExternalMcpServerConfig = {
    id: existing?.id ?? input.server.id ?? `mcp_${crypto.randomUUID()}`,
    organizationId: input.organizationId,
    name: input.server.name,
    endpointUrl: safeEndpointUrl,
    transport: input.server.transport,
    enabled: input.server.enabled,
    authType: input.server.authType,
    headerName: input.server.headerName ?? null,
    allowedTools: [...new Set(input.server.allowedTools)],
    blockedTools: [...new Set(input.server.blockedTools)],
    readOnlyTools: [...new Set(input.server.readOnlyTools)],
    requireApprovalForWrites: input.server.requireApprovalForWrites,
    maxTimeoutMs: input.server.maxTimeoutMs,
    costClass: input.server.costClass,
    credentialCiphertext,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (existingIndex >= 0) {
    configs[existingIndex] = next;
  } else {
    configs.push(next);
  }
  await writeOrgConfigs(input.organizationId, configs, input.env);
  return toExternalMcpPublic(next);
}

export async function deleteExternalMcpServerConfig(input: {
  organizationId: string;
  serverId: string;
  env?: { KV?: SamExternalMcpKv };
}): Promise<boolean> {
  const configs = await readOrgConfigs(input.organizationId, input.env);
  const filtered = configs.filter((item) => item.id !== input.serverId);
  if (filtered.length === configs.length) return false;
  await writeOrgConfigs(input.organizationId, filtered, input.env);
  return true;
}

export async function resolveExternalMcpHeaders(
  config: ExternalMcpServerConfig,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (config.authType === "none" || !config.credentialCiphertext) {
    return headers;
  }
  const map = await decryptCredentialMap(config.credentialCiphertext);
  const secret = map?.external_mcp;
  if (!secret) return headers;
  if (config.authType === "bearer") {
    headers.authorization = `Bearer ${secret}`;
  } else if (config.authType === "api_key_header" && config.headerName) {
    headers[config.headerName] = secret;
  }
  return headers;
}
