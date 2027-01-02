import { SamExternalMcpRepository } from "./SamExternalMcpRepository";
import {
  getLegacyExternalMcpCredentialKeyId,
  inspectLegacyKvCredential,
} from "./samExternalMcpCrypto";
import { computeSchemaFingerprint } from "./samExternalMcpSchemaValidator";
import {
  listExternalMcpServerConfigs,
  type SamExternalMcpKv,
} from "./samExternalMcpStore";

export type ExternalMcpLegacyImportInput = {
  organizationId: string;
  kvEnv?: { KV?: SamExternalMcpKv };
  repo?: SamExternalMcpRepository;
};
export async function importLegacyKvConnectionsToQuarantine(
  input: ExternalMcpLegacyImportInput,
) {
  const repo = input.repo ?? new SamExternalMcpRepository();
  const kvEnv =
    input.kvEnv ??
    (await import("cloudflare:workers").then(
      ({ env }) => env,
      () => undefined,
    ));
  const configs = await listExternalMcpServerConfigs(
    input.organizationId,
    kvEnv,
  );
  const importedAt = new Date().toISOString();
  let inserted = 0;
  for (const config of configs) {
    const credentialStatus = await inspectLegacyKvCredential(
      config.credentialCiphertext,
    );
    const credentialKeyId =
      credentialStatus === "present"
        ? await getLegacyExternalMcpCredentialKeyId()
        : null;
    const id = `mcpq_${await computeSchemaFingerprint([input.organizationId, config.id])}`;
    const saved = await repo.upsertLegacyQuarantineEntry({
      id,
      organizationId: input.organizationId,
      legacyServerId: config.id,
      name: config.name,
      endpointUrl: config.endpointUrl,
      transport: config.transport,
      authKind: config.authType,
      headerName: config.headerName,
      costClass: config.costClass,
      allowedToolsJson: JSON.stringify(config.allowedTools),
      blockedToolsJson: JSON.stringify(config.blockedTools),
      readOnlyToolsJson: JSON.stringify(config.readOnlyTools),
      maxTimeoutMs: config.maxTimeoutMs,
      credentialCiphertext: config.credentialCiphertext,
      credentialKeyId,
      credentialStatus,
      legacyUpdatedAt: config.updatedAt,
      importedAt,
    });
    if (saved) inserted++;
  }
  return { scanned: configs.length, inserted };
}
