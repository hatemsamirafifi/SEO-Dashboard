import {
  externalMcpAuthTypeSchema,
  type ExternalMcpAuthType,
  type ExternalMcpCredentialPayload,
} from "@/shared/samExternalMcp";

export type CredentialDraft = {
  authKind: ExternalMcpAuthType;
  headerName: string;
  token: string;
  apiKey: string;
  username: string;
  appPassword: string;
};

export const emptyCredentialDraft = (
  authKind: ExternalMcpAuthType = "none",
): CredentialDraft => ({
  authKind,
  headerName: "x-api-key",
  token: "",
  apiKey: "",
  username: "",
  appPassword: "",
});

export function buildCredentialPayload(
  draft: CredentialDraft,
): ExternalMcpCredentialPayload | undefined {
  if (draft.authKind === "none") return undefined;
  if (draft.authKind === "bearer") {
    return draft.token.trim()
      ? { authKind: "bearer", token: draft.token.trim() }
      : undefined;
  }
  if (draft.authKind === "api_key_header") {
    return draft.apiKey.trim() && draft.headerName.trim()
      ? {
          authKind: "api_key_header",
          headerName: draft.headerName.trim(),
          apiKey: draft.apiKey.trim(),
        }
      : undefined;
  }
  return draft.username.trim() && draft.appPassword
    ? {
        authKind: "basic_app_password",
        username: draft.username.trim(),
        appPassword: draft.appPassword,
      }
    : undefined;
}

export function SamExternalMcpCredentialFields({
  idPrefix,
  draft,
  onChange,
  showAuthSelector = true,
}: {
  idPrefix: string;
  draft: CredentialDraft;
  onChange: (next: CredentialDraft) => void;
  showAuthSelector?: boolean;
}) {
  return (
    <>
      {showAuthSelector ? (
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">Authentication</span>
          <select
            id={`${idPrefix}-auth`}
            className="select select-sm select-bordered"
            value={draft.authKind}
            onChange={(e) => {
              const parsed = externalMcpAuthTypeSchema.safeParse(
                e.target.value,
              );
              if (parsed.success) {
                onChange({ ...draft, authKind: parsed.data });
              }
            }}
          >
            <option value="none">No auth</option>
            <option value="bearer">Bearer token</option>
            <option value="api_key_header">API key header</option>
            <option value="basic_app_password">
              Basic / WordPress App Password
            </option>
          </select>
        </label>
      ) : null}

      {draft.authKind === "bearer" ? (
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">Bearer token</span>
          <input
            id={`${idPrefix}-token`}
            type="password"
            autoComplete="new-password"
            dir="ltr"
            className="input input-sm input-bordered"
            placeholder="Secret token (encrypted at rest)"
            value={draft.token}
            onChange={(e) => onChange({ ...draft, token: e.target.value })}
          />
        </label>
      ) : null}

      {draft.authKind === "api_key_header" ? (
        <>
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium">Header name</span>
            <input
              id={`${idPrefix}-header`}
              dir="ltr"
              className="input input-sm input-bordered"
              placeholder="x-api-key"
              value={draft.headerName}
              onChange={(e) =>
                onChange({ ...draft, headerName: e.target.value })
              }
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium">API key</span>
            <input
              id={`${idPrefix}-apikey`}
              type="password"
              autoComplete="new-password"
              dir="ltr"
              className="input input-sm input-bordered"
              placeholder="Secret API key (encrypted at rest)"
              value={draft.apiKey}
              onChange={(e) => onChange({ ...draft, apiKey: e.target.value })}
            />
          </label>
        </>
      ) : null}

      {draft.authKind === "basic_app_password" ? (
        <>
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium">Username</span>
            <input
              id={`${idPrefix}-username`}
              autoComplete="off"
              dir="ltr"
              className="input input-sm input-bordered"
              placeholder="Dedicated read-only user"
              value={draft.username}
              onChange={(e) => onChange({ ...draft, username: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium">Application Password</span>
            <input
              id={`${idPrefix}-app-password`}
              type="password"
              autoComplete="new-password"
              dir="ltr"
              className="input input-sm input-bordered"
              placeholder="Application password (encrypted at rest)"
              value={draft.appPassword}
              onChange={(e) =>
                onChange({ ...draft, appPassword: e.target.value })
              }
            />
          </label>
        </>
      ) : null}
    </>
  );
}
