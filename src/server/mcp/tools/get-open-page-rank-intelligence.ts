/**
 * Provider-aware Open Page Rank intelligence tool for SAM and OpenSEO MCP.
 *
 * Strict safety contracts:
 * - Zero automatic quota-consuming tool execution (`mode: "status_and_cost_preview"`
 *   by default, spending 0 quota).
 * - External AI transmission is gated by `allowExternalAiTransmission` in Settings
 *   (when false, full raw provider outputs are withheld and only safe governance /
 *   quota estimates + non-raw status are exposed).
 * - Explicitly separates domain-level OPR from page-level strength, distinguishes
 *   authority-weighted referring domains from literal backlink counts, preserves
 *   `found: false` -> `null` (never coerces missing to 0), and keeps Engine C
 *   pinned `inactive_blocked` (`numericKd: null`).
 */
import { z } from "zod";
import { buildProjectMeta } from "@/server/mcp/context";
import { mcpResponse } from "@/server/mcp/formatters";
import { optionalMetaOutputSchema } from "@/server/mcp/output-schemas";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import { projectIdSchema } from "@/server/mcp/schemas";
import {
  enrichWithOpenPageRank,
  previewOpenPageRankBatchCost,
} from "@/server/features/openpagerank/OpenPageRankService";
import { resolveOpenPageRankConfig } from "@/server/features/settings/services/OpenPageRankSettingsService";

const inputSchema = {
  projectId: projectIdSchema,
  targets: z
    .array(z.string().min(1))
    .max(25)
    .optional()
    .default([])
    .describe(
      "Candidate domains, hostnames, or URLs to inspect or estimate quota for.",
    ),
  mode: z
    .enum(["status_and_cost_preview", "fetch_with_confirmation"])
    .optional()
    .default("status_and_cost_preview")
    .describe(
      "Defaults to zero-cost status/quota preview. Live lookup requires explicit confirmQuotaSpend=true.",
    ),
  confirmQuotaSpend: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "Must be explicitly true (after user approval) to dispatch one live POST /v1/domains/bulk request.",
    ),
  includeHistory: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "Include monthly history trend counts when confirmed for live fetch.",
    ),
} as const;

type Args = z.infer<z.ZodObject<typeof inputSchema>>;

const POLICY_LIMITATIONS = [
  "domain_level_only_not_page_level_authority",
  "weighted_referring_domains_not_literal_backlink_count",
  "missing_domains_stay_null_never_coerced_to_zero",
  "not_equivalent_to_moz_da_pa_mangools_lps_or_seranking_inlink_rank",
  "engine_c_remains_inactive_blocked_numeric_kd_null",
] as const;

export const getOpenPageRankIntelligenceTool = {
  name: "get_open_page_rank_intelligence",
  config: {
    description:
      "Inspect Open Page Rank configuration, quota cost estimate, and governance rules (0 quota spent by default), or fetch explicitly user-confirmed domain/host authority metrics. Never treats OPR as validated KD or page-level authority.",
    inputSchema,
    outputSchema: z
      .object({
        executedLiveLookup: z.boolean(),
        quotaConsumed: z.number().int().min(0),
        ...optionalMetaOutputSchema,
      })
      .passthrough(),
  },
  handler: withMcpProjectAuth(async (args: Args, auth) => {
    const meta = buildProjectMeta(
      auth,
      args.projectId,
      `/p/${args.projectId}/domain`,
    );
    const targets =
      args.targets.length > 0
        ? args.targets
        : auth.project.domain
          ? [auth.project.domain]
          : [];
    const [config, preview] = await Promise.all([
      resolveOpenPageRankConfig({
        organizationId: auth.auth.organizationId,
        projectId: auth.project.id,
      }),
      previewOpenPageRankBatchCost({
        organizationId: auth.auth.organizationId,
        projectId: auth.project.id,
        targets,
      }),
    ]);

    if (args.mode !== "fetch_with_confirmation" || !args.confirmQuotaSpend) {
      return mcpResponse({
        text: [
          `Open Page Rank preview [0 quota consumed]: enabled=${preview.enabled}, configured=${preview.configured}, targets=${targets.length}, estimatedQuotaCost=${preview.estimatedQuotaCost} unique registered domain(s), lastKnownRemaining=${preview.lastKnownRemaining ?? "unknown"}, lastAsOf=${preview.lastKnownAsOf ?? "unknown"}.`,
          "No external API request was sent (confirmQuotaSpend=true required after user confirmation). OPR scores registered domains/hosts on a Common Crawl 0-10 scale—never page-level strength, never literal backlinks, and never a validated KD score.",
        ].join(" "),
        meta,
        structuredContent: {
          executedLiveLookup: false,
          quotaConsumed: 0,
          preview,
          externalAiTransmissionAllowed:
            config.settings.allowExternalAiTransmission,
          engineCState: {
            status: "inactive_blocked",
            activationAllowed: false,
            numericKd: null,
          },
          limitations: [...POLICY_LIMITATIONS],
        },
      });
    }

    if (!config.settings.allowExternalAiTransmission) {
      return mcpResponse({
        text: "Open Page Rank external AI model transmission is disabled in Settings (`allowExternalAiTransmission: false`); live provider metrics were not transmitted to external models. Quota consumed: 0.",
        meta,
        structuredContent: {
          executedLiveLookup: false,
          quotaConsumed: 0,
          blockedReason: "external_ai_transmission_disabled_in_settings",
          preview,
          engineCState: {
            status: "inactive_blocked",
            activationAllowed: false,
            numericKd: null,
          },
          limitations: [...POLICY_LIMITATIONS],
        },
      });
    }

    const result = await enrichWithOpenPageRank({
      organizationId: auth.auth.organizationId,
      projectId: auth.project.id,
      targets,
      includeHistory: args.includeHistory,
    });

    return mcpResponse({
      text: [
        `Open Page Rank [${result.actualQuotaConsumedEstimate} domain(s) consumed, as_of=${result.asOf}]:`,
        ...result.items.map((item) =>
          !item.found
            ? `- ${item.requestedInput}: found=false (OPR=null, globalRank=null, weightedReferringDomains=null — missing domain, not zero)`
            : `- ${item.normalizedHost ?? item.requestedInput} [${item.authorityScope}]: OPR=${item.openPageRank ?? "null"}, globalRank=${item.globalRank ?? "null"}, weightedRef=${item.authorityWeightedReferringDomains ?? "null"} (history: ${item.measuredHistoryCount} measured / ${item.estimatedHistoryCount} estimated)`,
        ),
      ].join("\n"),
      meta,
      structuredContent: {
        executedLiveLookup: true,
        quotaConsumed: result.actualQuotaConsumedEstimate,
        asOf: result.asOf,
        retrievedAt: result.retrievedAt,
        items: result.items.map((item) => ({
          requestedInput: item.requestedInput,
          normalizedHost: item.normalizedHost,
          registeredDomain: item.registeredDomain,
          authorityScope: item.authorityScope,
          found: item.found,
          status: item.status,
          openPageRank: item.openPageRank,
          globalRank: item.globalRank,
          authorityWeightedReferringDomains:
            item.authorityWeightedReferringDomains,
          asOf: item.asOf,
          retrievedAt: item.retrievedAt,
          measuredHistoryCount: item.measuredHistoryCount,
          estimatedHistoryCount: item.estimatedHistoryCount,
        })),
        engineCState: {
          status: "inactive_blocked",
          activationAllowed: false,
          numericKd: null,
        },
        limitations: [...POLICY_LIMITATIONS],
      },
    });
  }),
};
