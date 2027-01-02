/* eslint-disable max-lines -- keeps WordPress identity verification, capability mapping, and read helpers together */
import type { z } from "zod";
import type { ExternalMcpErrorCode } from "@/shared/samExternalMcp";
import {
  buildWordPressMcpEndpointUrl,
  getWordPressSiteUrlFromEndpoint,
} from "@/shared/samWordPressEndpoint";
import { SamExternalMcpExecutionService } from "../mcp/SamExternalMcpExecutionService";
import {
  SamExternalMcpRepository,
  type ExternalMcpTool,
} from "../mcp/SamExternalMcpRepository";
import type { ExternalMcpServiceConnectionRef } from "../mcp/SamExternalMcpService";
import { ExternalMcpClientError } from "../mcp/samExternalMcpClient";
import { externalMcpGrantMatches } from "../mcp/samExternalMcpConnectionAccess";
import {
  isExternalMcpReadTool,
  isOpenSeoWordPressWriteServerReadHelper,
} from "../mcp/samExternalMcpReadPolicy";
import {
  computeWordPressSiteIdentityHash,
  SamWordPressRepository,
} from "./SamWordPressRepository";
import {
  matchesWordPressReadAbility,
  normalizeExternalMcpWordPressPayload,
  OPENSEO_WP_READ_ABILITIES as abilities,
  OPENSEO_WP_SUPPORTED_CONTRACT_MAJOR,
  type WordPressReadAbility,
  type WordPressWriteAbility,
  wpGetContentInputSchema,
  wpGetContentSchema,
  wpGetMediaInputSchema,
  wpGetMediaSchema,
  wpGetSeoMetadataInputSchema,
  wpGetSeoMetadataSchema,
  wpGetSiteIdentityInputSchema,
  wpSiteIdentitySchema,
  wpInspectBuilderInputSchema,
  wpInspectBuilderSchema,
  wpInspectInternalLinksInputSchema,
  wpInspectInternalLinksSchema,
  wpListContentInputSchema,
  wpListContentSchema,
  wpListMediaInputSchema,
  wpListMediaSchema,
  wpListTaxonomiesInputSchema,
  wpListTaxonomiesSchema,
} from "./samWordPressContracts";
import { wpWriteAbilityContracts } from "./samWordPressWriteContracts";

type Ref = ExternalMcpServiceConnectionRef;
type Contract = {
  input: z.ZodType;
  output: z.ZodType<{ contract_version: string }>;
};

const contracts = {
  getSiteIdentity: {
    input: wpGetSiteIdentityInputSchema,
    output: wpSiteIdentitySchema,
  },
  listContent: { input: wpListContentInputSchema, output: wpListContentSchema },
  getContent: { input: wpGetContentInputSchema, output: wpGetContentSchema },
  listTaxonomies: {
    input: wpListTaxonomiesInputSchema,
    output: wpListTaxonomiesSchema,
  },
  listMedia: { input: wpListMediaInputSchema, output: wpListMediaSchema },
  getMedia: { input: wpGetMediaInputSchema, output: wpGetMediaSchema },
  getSeoMetadata: {
    input: wpGetSeoMetadataInputSchema,
    output: wpGetSeoMetadataSchema,
  },
  inspectInternalLinks: {
    input: wpInspectInternalLinksInputSchema,
    output: wpInspectInternalLinksSchema,
  },
  inspectBuilder: {
    input: wpInspectBuilderInputSchema,
    output: wpInspectBuilderSchema,
  },
} satisfies Record<keyof typeof abilities, Contract>;

type ToolStatus =
  | "granted"
  | "discovered_ungranted"
  | "missing"
  | "schema_changed"
  | "blocked_unknown";
type ToolCapability = {
  name: string;
  abilitySlug: string | null;
  status: ToolStatus;
};

export class WordPressAdapterError extends ExternalMcpClientError {
  constructor(
    code: ExternalMcpErrorCode,
    readonly userMessage: string,
  ) {
    super(code);
  }
}

function selectTool(catalog: ExternalMcpTool[], ability: WordPressReadAbility) {
  const matching = catalog.filter((tool) =>
    matchesWordPressReadAbility(tool, ability),
  );
  return matching.length === 1 && isExternalMcpReadTool(matching[0])
    ? matching[0]
    : undefined;
}

function checkContractVersion(version: string) {
  const match = /^(\d+)\.\d+\.\d+$/.exec(version);
  if (!match || Number(match[1]) !== OPENSEO_WP_SUPPORTED_CONTRACT_MAJOR)
    throw new WordPressAdapterError(
      "PROTOCOL_ERROR",
      "This version of the WordPress Companion contract is unsupported.",
    );
}

export class SamWordPressAdapterService {
  private readonly registry: SamExternalMcpRepository;
  private readonly snapshots: SamWordPressRepository;
  private readonly execution: Pick<SamExternalMcpExecutionService, "invoke">;

  constructor(
    options: {
      registry?: SamExternalMcpRepository;
      snapshots?: SamWordPressRepository;
      execution?: Pick<SamExternalMcpExecutionService, "invoke">;
    } = {},
  ) {
    this.registry = options.registry ?? new SamExternalMcpRepository();
    this.snapshots = options.snapshots ?? new SamWordPressRepository();
    this.execution =
      options.execution ??
      new SamExternalMcpExecutionService({ repo: this.registry });
  }

  private async getConnection(input: Ref) {
    await this.registry.assertAuthorizedScope(input.scope, input.actorUserId);
    const connection = await this.registry.getConnectionForScope(
      input.scope,
      input.connectionId,
    );
    if (connection?.kind !== "wordpress")
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    return connection;
  }

  private async read<T extends { contract_version: string }>(
    ref: Ref,
    ability: WordPressReadAbility,
    contract: { input: z.ZodType; output: z.ZodType<T> },
    args: unknown,
  ) {
    const connection = await this.getConnection(ref);
    const expectedSiteUrl = getWordPressSiteUrlFromEndpoint(
      connection.endpointUrl,
    );
    if (!expectedSiteUrl) {
      throw new WordPressAdapterError(
        "INVALID_TOOL_INPUT",
        "The connection must use the dedicated HTTPS OpenSEO WordPress MCP endpoint.",
      );
    }
    const input = contract.input.safeParse(args);
    if (!input.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const [catalog, grants] = await Promise.all([
      this.registry.listCatalog(ref),
      this.registry.listActiveToolGrants(ref),
    ]);
    const selected = selectTool(catalog, ability);
    if (
      !selected ||
      !grants.some((grant) => externalMcpGrantMatches(selected, grant))
    ) {
      throw new WordPressAdapterError(
        "PERMISSION_DENIED",
        "Refresh the catalog and grant this OpenSEO ability in Tools before using it.",
      );
    }
    const result = await this.execution.invoke({
      ...ref,
      entryPoint: "direct_api",
      expectedConfigVersion: connection.configVersion,
      toolId: selected.id,
      args: input.data,
    });
    if (!result.ok) throw new ExternalMcpClientError(result.errorCode);
    const parsed = contract.output.safeParse(
      normalizeExternalMcpWordPressPayload(result.data),
    );
    if (!parsed.success) throw new ExternalMcpClientError("PROTOCOL_ERROR");
    checkContractVersion(parsed.data.contract_version);
    return {
      connection,
      expectedSiteUrl,
      result: { ...result, data: parsed.data },
    };
  }

  async verifyAndSaveSiteIdentity(ref: Ref) {
    const { connection, expectedSiteUrl, result } = await this.read(
      ref,
      abilities.getSiteIdentity,
      contracts.getSiteIdentity,
      {},
    );
    const data = result.data;
    const siteUrl = buildWordPressMcpEndpointUrl(data.site_url, "pretty");
    if (!siteUrl.ok || siteUrl.siteUrl !== expectedSiteUrl) {
      throw new WordPressAdapterError(
        "PROTOCOL_ERROR",
        "The reported WordPress site does not match the configured MCP endpoint.",
      );
    }
    const homeUrl = URL.parse(data.home_url);
    if (
      !homeUrl ||
      !["https:", "http:"].includes(homeUrl.protocol) ||
      homeUrl.username ||
      homeUrl.password ||
      homeUrl.search ||
      homeUrl.hash
    ) {
      throw new ExternalMcpClientError("PROTOCOL_ERROR");
    }

    const identity = {
      siteUrl: siteUrl.siteUrl,
      homeUrl: homeUrl.href.replace(/\/+$/, ""),
      blogId: data.blog_id,
      isMultisite: data.is_multisite,
    };
    const now = new Date().toISOString();
    await this.snapshots.saveVerifiedSiteSnapshot({
      ...ref,
      expectedConfigVersion: connection.configVersion,
      expectedCatalogVersion: connection.catalogVersion,
      snapshot: {
        site: {
          ...identity,
          isSubdirectoryInstall: data.is_subdirectory_install,
          siteName: data.site_name,
          wpVersion: data.wp_version,
          phpVersion: data.php_version,
          mcpAdapterVersion: data.mcp_adapter_version,
          companionVersion: data.companion_version,
          contractVersion: data.contract_version,
          locale: data.locale,
          timezone: data.timezone,
          activeThemeName: data.active_theme.name,
          activeThemeStylesheet: data.active_theme.stylesheet,
          activeThemeVersion: data.active_theme.version,
          readPublicGranted: data.current_user_scopes.read_public,
          readPrivateGranted: data.current_user_scopes.read_private,
          writeCreateDraftGranted:
            data.current_user_scopes.create_draft ?? false,
          writeEditDraftGranted: data.current_user_scopes.edit_draft ?? false,
          writeEditDraftSeoGranted:
            data.current_user_scopes.edit_draft_seo ?? false,
          siteIdentityHash: await computeWordPressSiteIdentityHash(identity),
          lastVerifiedAt: now,
          updatedAt: now,
        },
        detectedPlugins: data.detected_plugins.map((plugin) => ({
          pluginSlug: plugin.plugin_slug,
          pluginKind: plugin.plugin_kind,
          displayName: plugin.display_name,
          version: plugin.version,
          active: plugin.active,
          supportStatus: plugin.support_status,
          updatedAt: now,
        })),
        contentTypes: data.eligible_post_types.map((type) => ({
          postType: type.post_type,
          label: type.label,
          public: type.public,
          readable: type.readable,
          updatedAt: now,
        })),
      },
    });
    const snapshot = await this.getSnapshot(ref);
    if (!snapshot) throw new ExternalMcpClientError("PERMISSION_DENIED");
    return {
      snapshot,
      contractCompatible: true as const,
      warnings: snapshot.unsupportedCapabilities,
    };
  }

  private getSnapshot(ref: Ref) {
    return this.snapshots.getSiteSnapshotForScope(
      ref.scope,
      ref.connectionId,
      ref.actorUserId,
    );
  }

  async getConnectionWordPressCapabilities(ref: Ref) {
    await this.getConnection(ref);
    const [snapshot, catalog, grants, reviews] = await Promise.all([
      this.getSnapshot(ref),
      this.registry.listCatalog(ref),
      this.registry.listActiveToolGrants(ref),
      this.snapshots.listLatestToolReviews(ref),
    ]);
    const expected = Object.values(abilities);
    const toolStatuses: ToolCapability[] = expected.map((ability) => {
      const tool = selectTool(catalog, ability);
      const grant =
        tool && grants.find((item) => externalMcpGrantMatches(tool, item));
      const review = tool && reviews.find((item) => item.toolId === tool.id);
      let status: ToolStatus = "missing";
      if (grant) status = "granted";
      else if (tool) {
        status =
          review?.effect === "allow_read" &&
          review.schemaFingerprint !== tool.schemaFingerprint
            ? "schema_changed"
            : "discovered_ungranted";
      } else if (
        catalog.some((item) => matchesWordPressReadAbility(item, ability))
      )
        status = "blocked_unknown";
      return {
        name: tool?.remoteName ?? ability.toolName,
        abilitySlug: ability.slug,
        status,
      };
    });
    for (const tool of catalog) {
      if (
        !expected.some((ability) => matchesWordPressReadAbility(tool, ability))
      ) {
        toolStatuses.push({
          name: tool.remoteName,
          abilitySlug: null,
          status: "blocked_unknown",
        });
      }
    }
    return { snapshot, toolStatuses };
  }

  async listContent(ref: Ref, args: z.input<typeof wpListContentInputSchema>) {
    return (
      await this.read(ref, abilities.listContent, contracts.listContent, args)
    ).result;
  }

  async getContent(ref: Ref, args: z.input<typeof wpGetContentInputSchema>) {
    return (
      await this.read(ref, abilities.getContent, contracts.getContent, args)
    ).result;
  }

  async listTaxonomies(
    ref: Ref,
    args: z.input<typeof wpListTaxonomiesInputSchema>,
  ) {
    return (
      await this.read(
        ref,
        abilities.listTaxonomies,
        contracts.listTaxonomies,
        args,
      )
    ).result;
  }

  async listMedia(ref: Ref, args: z.input<typeof wpListMediaInputSchema>) {
    return (
      await this.read(ref, abilities.listMedia, contracts.listMedia, args)
    ).result;
  }

  async getMedia(ref: Ref, args: z.input<typeof wpGetMediaInputSchema>) {
    return (await this.read(ref, abilities.getMedia, contracts.getMedia, args))
      .result;
  }

  async getSeoMetadata(
    ref: Ref,
    args: z.input<typeof wpGetSeoMetadataInputSchema>,
  ) {
    return (
      await this.read(
        ref,
        abilities.getSeoMetadata,
        contracts.getSeoMetadata,
        args,
      )
    ).result;
  }

  async inspectInternalLinks(
    ref: Ref,
    args: z.input<typeof wpInspectInternalLinksInputSchema>,
  ) {
    return (
      await this.read(
        ref,
        abilities.inspectInternalLinks,
        contracts.inspectInternalLinks,
        args,
      )
    ).result;
  }

  async inspectBuilder(
    ref: Ref,
    args: z.input<typeof wpInspectBuilderInputSchema>,
  ) {
    return (
      await this.read(
        ref,
        abilities.inspectBuilder,
        contracts.inspectBuilder,
        args,
      )
    ).result;
  }

  async getDraftState(
    ref: Ref,
    args: z.input<typeof wpWriteAbilityContracts.getDraftState.input>,
  ) {
    return (
      await this.readHelper(
        ref,
        wpWriteAbilityContracts.getDraftState.ability,
        wpWriteAbilityContracts.getDraftState,
        args,
      )
    ).result;
  }

  async getMutationReceipt(
    ref: Ref,
    args: z.input<typeof wpWriteAbilityContracts.getMutationReceipt.input>,
  ) {
    return (
      await this.readHelper(
        ref,
        wpWriteAbilityContracts.getMutationReceipt.ability,
        wpWriteAbilityContracts.getMutationReceipt,
        args,
      )
    ).result;
  }

  async listMutationReceipts(
    ref: Ref,
    args: z.input<typeof wpWriteAbilityContracts.listMutationReceipts.input>,
  ) {
    return (
      await this.readHelper(
        ref,
        wpWriteAbilityContracts.listMutationReceipts.ability,
        wpWriteAbilityContracts.listMutationReceipts,
        args,
      )
    ).result;
  }

  private async readHelper<T extends { contract_version: string }>(
    ref: Ref,
    ability: WordPressWriteAbility,
    contract: { input: z.ZodType; output: z.ZodType<T> },
    args: unknown,
  ) {
    const connection = await this.getConnection(ref);
    const input = contract.input.safeParse(args);
    if (!input.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const [catalog, grants] = await Promise.all([
      this.registry.listCatalog(ref),
      this.registry.listActiveToolGrants(ref),
    ]);
    const matching = catalog.filter((tool) =>
      matchesWordPressReadAbility(tool, ability),
    );
    const selected =
      matching.length === 1 &&
      isOpenSeoWordPressWriteServerReadHelper(matching[0], connection)
        ? matching[0]
        : undefined;
    if (
      !selected ||
      !grants.some((grant) => externalMcpGrantMatches(selected, grant))
    ) {
      throw new WordPressAdapterError(
        "PERMISSION_DENIED",
        "Refresh the catalog and grant this OpenSEO inspection ability in Tools before using it.",
      );
    }
    const result = await this.execution.invoke({
      ...ref,
      entryPoint: "direct_api",
      expectedConfigVersion: connection.configVersion,
      toolId: selected.id,
      args: input.data,
    });
    if (!result.ok) throw new ExternalMcpClientError(result.errorCode);
    const parsed = contract.output.safeParse(
      normalizeExternalMcpWordPressPayload(result.data),
    );
    if (!parsed.success) throw new ExternalMcpClientError("PROTOCOL_ERROR");
    checkContractVersion(parsed.data.contract_version);
    return { connection, result: { ...result, data: parsed.data } };
  }
}
