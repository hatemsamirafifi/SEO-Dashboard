import { SeRankingClient } from "./client";
import type { SeRankingConfig } from "./types";

export * from "./types";
export * from "./schemas";
export * from "./entitlement";
export * from "./errors";
export * from "./credits";
export * from "./billing-reconciliation";
export * from "./aggregate-balance-baseline";
export * from "./aggregate-balance-baseline-policy";
export * from "./aggregate-balance-baseline-resumption";
export * from "./aggregate-balance-baseline-store";
export * from "./scoped-live-authorization";
export * from "./controlled-live-resumption";
export * from "./delayed-metering-closure";
export * from "./durable-credit-ledger";
export * from "./historical-billing-recovery";
export * from "./region-map";
export * from "./rateLimiter";
export * from "./client";
export * from "./keywords";
export * from "./domains";
export * from "./backlinks";
export * from "./projectSchemas";
export * from "./projectCatalog";
export * from "./projectAccess";
export * from "./projectParsers";
export * from "./project";

export function createSeRankingClient(
  config: SeRankingConfig,
): SeRankingClient {
  return new SeRankingClient(config);
}
