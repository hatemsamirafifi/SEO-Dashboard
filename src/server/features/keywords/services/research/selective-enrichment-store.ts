import { resetMangoolsBatchHoldFallback } from "./selective-enrichment-ledger";
import { resetSeRankingLedgerFallback } from "./selective-enrichment-seranking-ledger";
import { resetSelectiveTokenState } from "./selective-enrichment-token";

/**
 * Facade for durable selective-enrichment state: re-exports the ETag-CAS
 * confirmation-token bindings (from `./selective-enrichment-token`), the
 * Mangools/SE Ranking batch hold ledgers, and the enriched-entry R2 map from
 * `./selective-enrichment-cache`. Existing import paths stay unchanged.
 */

export {
  buildSelectiveRequestHash,
  canonicalEnrichKey,
  issueSelectiveConfirmationToken,
  verifyAndConsumeSelectiveConfirmationToken,
  type SelectiveConfirmationBindings,
  type SelectiveEnrichmentField,
} from "./selective-enrichment-token";
export {
  acquireSelectiveMangoolsBatchReservation,
  getActiveMangoolsBatchHoldUnits,
  getPendingSelectiveMangoolsBatchUnits,
  hasR2Cas,
  settleMangoolsBatchHoldUnits,
  type MangoolsBatchHoldHandle,
} from "./selective-enrichment-ledger";
export {
  getSelectiveSeRankingLedgerUsage,
  reserveSelectiveSeRankingUnits,
  type SelectiveSeRankingLedgerUsage,
  type SelectiveSeRankingReservation,
} from "./selective-enrichment-seranking-ledger";
export {
  loadSelectiveEnrichedMap,
  saveSelectiveEnrichedEntries,
  type SelectiveCachedMetricEntry,
  type SelectiveEnrichmentProvider,
} from "./selective-enrichment-cache";

/** Mangools on-demand KD is a desktop SERP lookup; SE Ranking export is device-neutral. */
export const SELECTIVE_ENRICHMENT_DEFAULT_DEVICE = "desktop";

export function resetSelectiveEnrichmentState(): void {
  resetSelectiveTokenState();
  resetMangoolsBatchHoldFallback();
  resetSeRankingLedgerFallback();
}
