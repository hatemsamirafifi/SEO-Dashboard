/* eslint-disable eslint/max-lines-per-function */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { instrumentMcpToolHandler } from "@/server/mcp/instrumentation";
import { getBacklinksOverviewTool } from "@/server/mcp/tools/get-backlinks-overview";
import { getBacklinksProfileTool } from "@/server/mcp/tools/get-backlinks-profile";
import { getDomainKeywordSuggestionsTool } from "@/server/mcp/tools/get-domain-keyword-suggestions";
import { getDomainOverviewTool } from "@/server/mcp/tools/get-domain-overview";
import { getRankTrackerTool } from "@/server/mcp/tools/get-rank-tracker";
import { getSerpResultsTool } from "@/server/mcp/tools/get-serp-results";
import { getGoogleAdsOverviewTool } from "@/server/mcp/tools/google-ads-tools";
import { createProjectTool } from "@/server/mcp/tools/create-project";
import { listProjectsTool } from "@/server/mcp/tools/list-projects";
import { listSavedKeywordsTool } from "@/server/mcp/tools/list-saved-keywords";
import {
  findSerpCompetitorsTool,
  getGoogleBusinessQuestionsTool,
  getKeywordMetricsTool,
  getLocalSerpResultsTool,
  getRankedKeywordsTool,
  searchLocalBusinessesTool,
} from "@/server/mcp/tools/dataforseo-research-tools";
import { researchKeywordsTool } from "@/server/mcp/tools/research-keywords";
import { saveKeywordsTool } from "@/server/mcp/tools/save-keywords";
import { getKeywordGapTool } from "@/server/mcp/tools/get-keyword-gap";
import { getMangoolsCachedIntelligenceTool } from "@/server/mcp/tools/get-mangools-cached-intelligence";
import { getSerperCachedKeywordsTool } from "@/server/mcp/tools/get-serper-cached-keywords";
import { getKgrCachedIntelligenceTool } from "@/server/mcp/tools/get-kgr-cached-intelligence";
import { getOpenPageRankIntelligenceTool } from "@/server/mcp/tools/get-open-page-rank-intelligence";
import {
  getSearchConsolePerformanceTool,
  inspectUrlsTool,
} from "@/server/mcp/tools/search-console-tools";
import {
  listGoogleAnalyticsPropertiesTool,
  listSearchConsoleSitesTool,
  setGoogleAnalyticsPropertyTool,
  setSearchConsoleSiteTool,
} from "@/server/mcp/tools/google-connection-tools";
import { submitIndexNowUrlsTool } from "@/server/mcp/tools/submit-indexnow-urls";
import {
  getAuditIssuesTool,
  getAuditPagesTool,
  getAuditStatusTool,
  runSiteAuditTool,
} from "@/server/mcp/tools/site-audit-tools";
import { cancelAuditTool } from "@/server/mcp/tools/site-audit-cancel-tool";
import { registerGetPageSchemaTool } from "@/server/mcp/tools/get-page-schema";
import {
  getAnalyticsLandingPagesTool,
  getAnalyticsOverviewTool,
} from "@/server/mcp/tools/analytics-tools";
import {
  getAnalyticsAcquisitionTool,
  getAnalyticsConversionsTool,
  getAnalyticsEventsTool,
} from "@/server/mcp/tools/analytics-reads-tools";
import { registerIntelligenceTools } from "@/server/mcp/tools/intelligence-tools";
import {
  generateReportTool,
  getAutopilotRunTool,
  getReportTool,
} from "@/server/mcp/tools/report-autopilot-tools";
import { whoamiTool } from "@/server/mcp/tools/whoami";

// Each handler is wrapped with instrumentMcpToolHandler so failures reach
// PostHog — the MCP route has no error middleware of its own. Tools are
// registered one explicit call at a time (not via a loop/helper) so each one's
// input/output schema types stay concrete, which the SDK's registerTool
// generics require to type the handler callback.
export function registerOpenSeoMcpTools(server: McpServer) {
  server.registerTool(
    whoamiTool.name,
    whoamiTool.config,
    instrumentMcpToolHandler(
      whoamiTool.name,
      whoamiTool.config.outputSchema,
      whoamiTool.handler,
    ),
  );
  server.registerTool(
    listProjectsTool.name,
    listProjectsTool.config,
    instrumentMcpToolHandler(
      listProjectsTool.name,
      listProjectsTool.config.outputSchema,
      listProjectsTool.handler,
    ),
  );
  server.registerTool(
    createProjectTool.name,
    createProjectTool.config,
    instrumentMcpToolHandler(
      createProjectTool.name,
      createProjectTool.config.outputSchema,
      createProjectTool.handler,
    ),
  );
  server.registerTool(
    listSavedKeywordsTool.name,
    listSavedKeywordsTool.config,
    instrumentMcpToolHandler(
      listSavedKeywordsTool.name,
      listSavedKeywordsTool.config.outputSchema,
      listSavedKeywordsTool.handler,
    ),
  );
  server.registerTool(
    researchKeywordsTool.name,
    researchKeywordsTool.config,
    instrumentMcpToolHandler(
      researchKeywordsTool.name,
      researchKeywordsTool.config.outputSchema,
      researchKeywordsTool.handler,
    ),
  );
  server.registerTool(
    saveKeywordsTool.name,
    saveKeywordsTool.config,
    instrumentMcpToolHandler(
      saveKeywordsTool.name,
      saveKeywordsTool.config.outputSchema,
      saveKeywordsTool.handler,
    ),
  );
  server.registerTool(
    getKeywordGapTool.name,
    getKeywordGapTool.config,
    instrumentMcpToolHandler(
      getKeywordGapTool.name,
      getKeywordGapTool.config.outputSchema,
      getKeywordGapTool.handler,
    ),
  );
  server.registerTool(
    getDomainOverviewTool.name,
    getDomainOverviewTool.config,
    instrumentMcpToolHandler(
      getDomainOverviewTool.name,
      getDomainOverviewTool.config.outputSchema,
      getDomainOverviewTool.handler,
    ),
  );
  server.registerTool(
    getDomainKeywordSuggestionsTool.name,
    getDomainKeywordSuggestionsTool.config,
    instrumentMcpToolHandler(
      getDomainKeywordSuggestionsTool.name,
      getDomainKeywordSuggestionsTool.config.outputSchema,
      getDomainKeywordSuggestionsTool.handler,
    ),
  );
  server.registerTool(
    getBacklinksOverviewTool.name,
    getBacklinksOverviewTool.config,
    instrumentMcpToolHandler(
      getBacklinksOverviewTool.name,
      getBacklinksOverviewTool.config.outputSchema,
      getBacklinksOverviewTool.handler,
    ),
  );
  server.registerTool(
    getBacklinksProfileTool.name,
    getBacklinksProfileTool.config,
    instrumentMcpToolHandler(
      getBacklinksProfileTool.name,
      getBacklinksProfileTool.config.outputSchema,
      getBacklinksProfileTool.handler,
    ),
  );
  server.registerTool(
    getSerpResultsTool.name,
    getSerpResultsTool.config,
    instrumentMcpToolHandler(
      getSerpResultsTool.name,
      getSerpResultsTool.config.outputSchema,
      getSerpResultsTool.handler,
    ),
  );
  server.registerTool(
    getRankTrackerTool.name,
    getRankTrackerTool.config,
    instrumentMcpToolHandler(
      getRankTrackerTool.name,
      getRankTrackerTool.config.outputSchema,
      getRankTrackerTool.handler,
    ),
  );
  server.registerTool(
    getRankedKeywordsTool.name,
    getRankedKeywordsTool.config,
    instrumentMcpToolHandler(
      getRankedKeywordsTool.name,
      getRankedKeywordsTool.config.outputSchema,
      getRankedKeywordsTool.handler,
    ),
  );
  server.registerTool(
    findSerpCompetitorsTool.name,
    findSerpCompetitorsTool.config,
    instrumentMcpToolHandler(
      findSerpCompetitorsTool.name,
      findSerpCompetitorsTool.config.outputSchema,
      findSerpCompetitorsTool.handler,
    ),
  );
  server.registerTool(
    searchLocalBusinessesTool.name,
    searchLocalBusinessesTool.config,
    instrumentMcpToolHandler(
      searchLocalBusinessesTool.name,
      searchLocalBusinessesTool.config.outputSchema,
      searchLocalBusinessesTool.handler,
    ),
  );
  server.registerTool(
    getLocalSerpResultsTool.name,
    getLocalSerpResultsTool.config,
    instrumentMcpToolHandler(
      getLocalSerpResultsTool.name,
      getLocalSerpResultsTool.config.outputSchema,
      getLocalSerpResultsTool.handler,
    ),
  );
  server.registerTool(
    getGoogleBusinessQuestionsTool.name,
    getGoogleBusinessQuestionsTool.config,
    instrumentMcpToolHandler(
      getGoogleBusinessQuestionsTool.name,
      getGoogleBusinessQuestionsTool.config.outputSchema,
      getGoogleBusinessQuestionsTool.handler,
    ),
  );
  server.registerTool(
    getKeywordMetricsTool.name,
    getKeywordMetricsTool.config,
    instrumentMcpToolHandler(
      getKeywordMetricsTool.name,
      getKeywordMetricsTool.config.outputSchema,
      getKeywordMetricsTool.handler,
    ),
  );
  server.registerTool(
    listSearchConsoleSitesTool.name,
    listSearchConsoleSitesTool.config,
    instrumentMcpToolHandler(
      listSearchConsoleSitesTool.name,
      listSearchConsoleSitesTool.config.outputSchema,
      listSearchConsoleSitesTool.handler,
    ),
  );
  server.registerTool(
    setSearchConsoleSiteTool.name,
    setSearchConsoleSiteTool.config,
    instrumentMcpToolHandler(
      setSearchConsoleSiteTool.name,
      setSearchConsoleSiteTool.config.outputSchema,
      setSearchConsoleSiteTool.handler,
    ),
  );
  server.registerTool(
    getSearchConsolePerformanceTool.name,
    getSearchConsolePerformanceTool.config,
    instrumentMcpToolHandler(
      getSearchConsolePerformanceTool.name,
      getSearchConsolePerformanceTool.config.outputSchema,
      getSearchConsolePerformanceTool.handler,
    ),
  );
  server.registerTool(
    inspectUrlsTool.name,
    inspectUrlsTool.config,
    instrumentMcpToolHandler(
      inspectUrlsTool.name,
      inspectUrlsTool.config.outputSchema,
      inspectUrlsTool.handler,
    ),
  );
  server.registerTool(
    submitIndexNowUrlsTool.name,
    submitIndexNowUrlsTool.config,
    instrumentMcpToolHandler(
      submitIndexNowUrlsTool.name,
      submitIndexNowUrlsTool.config.outputSchema,
      submitIndexNowUrlsTool.handler,
    ),
  );
  server.registerTool(
    runSiteAuditTool.name,
    runSiteAuditTool.config,
    instrumentMcpToolHandler(
      runSiteAuditTool.name,
      runSiteAuditTool.config.outputSchema,
      runSiteAuditTool.handler,
    ),
  );
  server.registerTool(
    getAuditStatusTool.name,
    getAuditStatusTool.config,
    instrumentMcpToolHandler(
      getAuditStatusTool.name,
      getAuditStatusTool.config.outputSchema,
      getAuditStatusTool.handler,
    ),
  );
  server.registerTool(
    cancelAuditTool.name,
    cancelAuditTool.config,
    instrumentMcpToolHandler(
      cancelAuditTool.name,
      cancelAuditTool.config.outputSchema,
      cancelAuditTool.handler,
    ),
  );
  server.registerTool(
    getAuditIssuesTool.name,
    getAuditIssuesTool.config,
    instrumentMcpToolHandler(
      getAuditIssuesTool.name,
      getAuditIssuesTool.config.outputSchema,
      getAuditIssuesTool.handler,
    ),
  );
  server.registerTool(
    getAuditPagesTool.name,
    getAuditPagesTool.config,
    instrumentMcpToolHandler(
      getAuditPagesTool.name,
      getAuditPagesTool.config.outputSchema,
      getAuditPagesTool.handler,
    ),
  );
  registerGetPageSchemaTool(server);
  registerIntelligenceTools(server);
  server.registerTool(
    getAnalyticsOverviewTool.name,
    getAnalyticsOverviewTool.config,
    instrumentMcpToolHandler(
      getAnalyticsOverviewTool.name,
      getAnalyticsOverviewTool.config.outputSchema,
      getAnalyticsOverviewTool.handler,
    ),
  );
  server.registerTool(
    getAnalyticsLandingPagesTool.name,
    getAnalyticsLandingPagesTool.config,
    instrumentMcpToolHandler(
      getAnalyticsLandingPagesTool.name,
      getAnalyticsLandingPagesTool.config.outputSchema,
      getAnalyticsLandingPagesTool.handler,
    ),
  );
  server.registerTool(
    listGoogleAnalyticsPropertiesTool.name,
    listGoogleAnalyticsPropertiesTool.config,
    instrumentMcpToolHandler(
      listGoogleAnalyticsPropertiesTool.name,
      listGoogleAnalyticsPropertiesTool.config.outputSchema,
      listGoogleAnalyticsPropertiesTool.handler,
    ),
  );
  server.registerTool(
    setGoogleAnalyticsPropertyTool.name,
    setGoogleAnalyticsPropertyTool.config,
    instrumentMcpToolHandler(
      setGoogleAnalyticsPropertyTool.name,
      setGoogleAnalyticsPropertyTool.config.outputSchema,
      setGoogleAnalyticsPropertyTool.handler,
    ),
  );
  registerAnalyticsReadTools(server);
  server.registerTool(
    generateReportTool.name,
    generateReportTool.config,
    instrumentMcpToolHandler(
      generateReportTool.name,
      generateReportTool.config.outputSchema,
      generateReportTool.handler,
    ),
  );
  server.registerTool(
    getReportTool.name,
    getReportTool.config,
    instrumentMcpToolHandler(
      getReportTool.name,
      getReportTool.config.outputSchema,
      getReportTool.handler,
    ),
  );
  server.registerTool(
    getAutopilotRunTool.name,
    getAutopilotRunTool.config,
    instrumentMcpToolHandler(
      getAutopilotRunTool.name,
      getAutopilotRunTool.config.outputSchema,
      getAutopilotRunTool.handler,
    ),
  );
  server.registerTool(
    getGoogleAdsOverviewTool.name,
    getGoogleAdsOverviewTool.config,
    instrumentMcpToolHandler(
      getGoogleAdsOverviewTool.name,
      getGoogleAdsOverviewTool.config.outputSchema,
      getGoogleAdsOverviewTool.handler,
    ),
  );
  server.registerTool(
    getMangoolsCachedIntelligenceTool.name,
    getMangoolsCachedIntelligenceTool.config,
    instrumentMcpToolHandler(
      getMangoolsCachedIntelligenceTool.name,
      getMangoolsCachedIntelligenceTool.config.outputSchema,
      getMangoolsCachedIntelligenceTool.handler,
    ),
  );
  server.registerTool(
    getSerperCachedKeywordsTool.name,
    getSerperCachedKeywordsTool.config,
    instrumentMcpToolHandler(
      getSerperCachedKeywordsTool.name,
      getSerperCachedKeywordsTool.config.outputSchema,
      getSerperCachedKeywordsTool.handler,
    ),
  );
  server.registerTool(
    getKgrCachedIntelligenceTool.name,
    getKgrCachedIntelligenceTool.config,
    instrumentMcpToolHandler(
      getKgrCachedIntelligenceTool.name,
      getKgrCachedIntelligenceTool.config.outputSchema,
      getKgrCachedIntelligenceTool.handler,
    ),
  );
  server.registerTool(
    getOpenPageRankIntelligenceTool.name,
    getOpenPageRankIntelligenceTool.config,
    instrumentMcpToolHandler(
      getOpenPageRankIntelligenceTool.name,
      getOpenPageRankIntelligenceTool.config.outputSchema,
      getOpenPageRankIntelligenceTool.handler,
    ),
  );
}

// Spec 010 overflow helper: the three analytics read tools register here so
// registerOpenSeoMcpTools stays under limits. Each registration is still one
// explicit call per tool (concrete schema types preserved per call site).
function registerAnalyticsReadTools(server: McpServer) {
  server.registerTool(
    getAnalyticsAcquisitionTool.name,
    getAnalyticsAcquisitionTool.config,
    instrumentMcpToolHandler(
      getAnalyticsAcquisitionTool.name,
      getAnalyticsAcquisitionTool.config.outputSchema,
      getAnalyticsAcquisitionTool.handler,
    ),
  );
  server.registerTool(
    getAnalyticsEventsTool.name,
    getAnalyticsEventsTool.config,
    instrumentMcpToolHandler(
      getAnalyticsEventsTool.name,
      getAnalyticsEventsTool.config.outputSchema,
      getAnalyticsEventsTool.handler,
    ),
  );
  server.registerTool(
    getAnalyticsConversionsTool.name,
    getAnalyticsConversionsTool.config,
    instrumentMcpToolHandler(
      getAnalyticsConversionsTool.name,
      getAnalyticsConversionsTool.config.outputSchema,
      getAnalyticsConversionsTool.handler,
    ),
  );
}
