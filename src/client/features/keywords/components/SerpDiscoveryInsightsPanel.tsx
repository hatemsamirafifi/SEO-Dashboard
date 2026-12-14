import { HelpCircle, Link2, Sparkles } from "lucide-react";
import type {
  CachedPeopleAlsoAskItem,
  CachedRelatedSearchItem,
  SerpFeatureExtractionStatus,
} from "@/server/features/keywords/services/research/serper-serp-features";
import type { UnifiedSeedEvidence } from "@/server/features/keywords/services/research/unified-discovery";

type Props = {
  seedEvidence: UnifiedSeedEvidence | null;
  relatedSearches: CachedRelatedSearchItem[];
  peopleAlsoAsk: CachedPeopleAlsoAskItem[];
  hasCachedSerp: boolean;
  relatedSearchesStatus?: SerpFeatureExtractionStatus;
  peopleAlsoAskStatus?: SerpFeatureExtractionStatus;
};

function describeEmptySerpFeature(
  label: string,
  status: SerpFeatureExtractionStatus | undefined,
  hasCachedSerp: boolean,
): string {
  if (status === "feature_disabled") {
    return `${label}: Disabled by Serper discovery settings toggle (0 credits).`;
  }
  if (status === "empty_in_cached_serp" || (!status && hasCachedSerp)) {
    return `${label}: Cached SERP contained no entries for this section (0 credits).`;
  }
  return `${label}: No cached SERP snapshot yet for this seed (0 credits; no automatic /search call sent).`;
}

export function SerpDiscoveryInsightsPanel({
  seedEvidence,
  relatedSearches,
  peopleAlsoAsk,
  hasCachedSerp,
  relatedSearchesStatus,
  peopleAlsoAskStatus,
}: Props) {
  if (!seedEvidence && !hasCachedSerp) return null;

  return (
    <div className="grid gap-3 md:grid-cols-2">
      {seedEvidence && (
        <div
          className="rounded-lg border border-base-300 bg-base-200/20 p-3 space-y-1.5 text-xs"
          data-testid="seed-evidence-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold flex items-center gap-1.5">
              <Sparkles className="size-3.5 text-primary" />
              Standalone Seed Evidence
            </span>
            <span className="badge badge-outline badge-xs">
              {seedEvidence.foundInCache
                ? seedEvidence.kdStale
                  ? "Cached (Stale) · 0u"
                  : "Cached · 0u"
                : "Not in cache"}
            </span>
          </div>
          <div dir="auto" className="font-semibold text-sm">
            {seedEvidence.keyword}
          </div>
          <div className="flex flex-wrap gap-3 text-[11px] text-base-content/80">
            <span>
              KD:{" "}
              <strong>
                {seedEvidence.keywordDifficulty !== null
                  ? `${seedEvidence.keywordDifficulty}/100`
                  : "Unavailable"}
              </strong>
            </span>
            <span>
              Volume:{" "}
              <strong>
                {seedEvidence.searchVolume !== null
                  ? seedEvidence.searchVolume
                  : "Unavailable"}
              </strong>
            </span>
            <span>
              CPC:{" "}
              <strong>
                {seedEvidence.cpc !== null ? seedEvidence.cpc : "Unavailable"}
              </strong>
            </span>
          </div>
          {seedEvidence.kdSource && (
            <div className="text-[11px] text-base-content/60">
              KD source: <code>{seedEvidence.kdSource}</code>
              {seedEvidence.kdUpdatedAt
                ? ` · ${new Date(seedEvidence.kdUpdatedAt).toLocaleDateString()}`
                : ""}
              {seedEvidence.serpCompetitorsCount > 0
                ? ` · ${seedEvidence.serpCompetitorsCount} cached SERP results`
                : ""}
            </div>
          )}
        </div>
      )}

      <div
        className="rounded-lg border border-base-300 bg-base-200/20 p-3 space-y-2 text-xs"
        data-testid="serp-features-discovery-panel"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold flex items-center gap-1.5">
            <HelpCircle className="size-3.5 text-primary" />
            Cached SERP Discovery (Related Searches &amp; PAA)
          </span>
          <span className="badge badge-ghost badge-xs">0u auto-search</span>
        </div>

        {relatedSearches.length === 0 && peopleAlsoAsk.length === 0 ? (
          <div className="space-y-1 text-[11px] text-base-content/60">
            <p>
              {describeEmptySerpFeature(
                "Related Searches",
                relatedSearchesStatus,
                hasCachedSerp,
              )}
            </p>
            <p>
              {describeEmptySerpFeature(
                "People Also Ask",
                peopleAlsoAskStatus,
                hasCachedSerp,
              )}
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {relatedSearches.length > 0 && (
              <div>
                <div className="text-[11px] font-medium text-base-content/70 mb-1">
                  Related Searches ({relatedSearches.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {relatedSearches.slice(0, 12).map((item) => (
                    <span
                      key={item.keyword}
                      dir="auto"
                      className="badge badge-sm badge-outline"
                    >
                      {item.keyword}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {peopleAlsoAsk.length > 0 && (
              <div>
                <div className="text-[11px] font-medium text-base-content/70 mb-1">
                  People Also Ask ({peopleAlsoAsk.length})
                </div>
                <ul className="space-y-1 text-[11px]">
                  {peopleAlsoAsk.slice(0, 8).map((q) => (
                    <li
                      key={q.question}
                      dir="auto"
                      className="flex items-start gap-1.5"
                    >
                      <span className="text-primary">•</span>
                      <span>{q.question}</span>
                      {q.url && (
                        <a
                          href={q.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-base-content/50 hover:text-primary shrink-0"
                          title={q.url}
                        >
                          <Link2 className="size-3" />
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
