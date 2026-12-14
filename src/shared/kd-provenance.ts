import type {
  KeywordDifficultySource,
  KeywordResearchAttribution,
} from "@/types/keywords";

export type CanonicalKdProviderId =
  | "mangools"
  | "seranking"
  | "dataforseo"
  | "openseo_estimated"
  | "unknown";

export const KD_SOURCE_LABELS: Record<CanonicalKdProviderId, string> = {
  mangools: "Mangools",
  seranking: "SE Ranking",
  dataforseo: "DataForSEO — Historical",
  openseo_estimated: "OpenSEO — Estimated",
  unknown: "Unknown Source",
};

/**
 * Normalize explicit KD provider tags to canonical IDs.
 * Never infers provider identity from cache storage prefixes (e.g. `dataforseo-cache/`).
 */
export function normalizeKdProviderId(
  rawSource?: string | null,
): CanonicalKdProviderId {
  if (!rawSource) return "unknown";
  const cleaned = rawSource.trim().toLowerCase();
  if (!cleaned || cleaned.includes("dataforseo-cache/")) {
    return "unknown";
  }

  switch (cleaned) {
    case "mangools":
    case "mangools_kd":
    case "mangools_serp":
    case "mangools_on_demand_kd":
    case "mangools_competitor_keywords":
    case "mangools_keyword_gap":
      return "mangools";
    case "seranking":
    case "se_ranking":
    case "seranking_export":
    case "seranking_cache":
      return "seranking";
    case "dataforseo":
    case "dataforseo_historical":
    case "dataforseo_historical_kd":
    case "dataforseo_labs":
      return "dataforseo";
    case "openseo_estimated":
    case "estimated_model":
      return "openseo_estimated";
    default:
      return "unknown";
  }
}

export function getKdSourceLabel(rawSource?: string | null): string {
  return KD_SOURCE_LABELS[normalizeKdProviderId(rawSource)];
}

export type ResolvedRowKdProvenance = {
  difficulty: number | null;
  sourceId: CanonicalKdProviderId;
  sourceLabel: string;
  updatedAt: string | null;
  rankUpdatedAt: number | null;
  stale: boolean;
  platform: "desktop" | "mobile" | null;
  evidenceCoverage: "high" | "partial" | "insufficient" | null;
  missingEvidenceReasons: string[];
  hasMultipleSources: boolean;
  toggleSources: Array<{
    key: string;
    sourceId: CanonicalKdProviderId;
    label: string;
    difficulty: number | null;
    updatedAt: string | null;
  }>;
};

type KdRowLike = {
  keywordDifficulty: number | null;
  selectedDifficultySource?: string;
  difficultySources?: Record<string, KeywordDifficultySource>;
  attribution?: KeywordResearchAttribution[];
  metricSources?: {
    keywordDifficulty?: string | null;
  };
  mangoolsDifficulty?: {
    difficulty: number | null;
    updatedAt: string | null;
    rankUpdatedAt: number | null;
    platform: "desktop" | "mobile";
    status: "available" | "unavailable";
    stale?: boolean;
    evidenceCoverage?: "high" | "partial" | "insufficient" | null;
    missingEvidenceReasons?: string[];
  } | null;
};

export function inferAttributionKdProvider(
  attribution?: KeywordResearchAttribution[],
): { sourceId: CanonicalKdProviderId; observedAt: string | null } {
  if (!attribution || attribution.length === 0) {
    return { sourceId: "unknown", observedAt: null };
  }
  for (const entry of attribution) {
    if (entry.source === "mangools") {
      return { sourceId: "mangools", observedAt: entry.observedAt ?? null };
    }
    if (entry.source === "seranking") {
      return { sourceId: "seranking", observedAt: entry.observedAt ?? null };
    }
    if (entry.source === "dataforseo") {
      return { sourceId: "dataforseo", observedAt: entry.observedAt ?? null };
    }
  }
  return {
    sourceId: "unknown",
    observedAt: attribution[0]?.observedAt ?? null,
  };
}

function buildSourceEntries(row: KdRowLike): Array<{
  key: string;
  sourceId: CanonicalKdProviderId;
  label: string;
  difficulty: number | null;
  updatedAt: string | null;
}> {
  if (!row.difficultySources) return [];
  return Object.entries(row.difficultySources).map(([key, src]) => {
    const sourceId = normalizeKdProviderId(src.provider || key);
    return {
      key,
      sourceId,
      label: KD_SOURCE_LABELS[sourceId],
      difficulty:
        typeof src.difficulty === "number" && Number.isFinite(src.difficulty)
          ? src.difficulty
          : null,
      updatedAt: src.updatedAt ?? null,
    };
  });
}

function buildMangoolsProvenance(
  row: KdRowLike,
  sourceEntries: ReturnType<typeof buildSourceEntries>,
): ResolvedRowKdProvenance {
  const md = row.mangoolsDifficulty!;
  return {
    difficulty: md.difficulty,
    sourceId: "mangools",
    sourceLabel: KD_SOURCE_LABELS.mangools,
    updatedAt: md.updatedAt,
    rankUpdatedAt: md.rankUpdatedAt,
    stale: Boolean(md.stale),
    platform: md.platform,
    evidenceCoverage: md.evidenceCoverage ?? null,
    missingEvidenceReasons: md.missingEvidenceReasons ?? [],
    hasMultipleSources: sourceEntries.length > 1,
    toggleSources: sourceEntries,
  };
}

function buildFallbackValueProvenance(
  row: KdRowLike,
  rawValue: number,
  selectedKey: string | null,
  sourceEntries: ReturnType<typeof buildSourceEntries>,
): ResolvedRowKdProvenance {
  const base = {
    difficulty: rawValue,
    rankUpdatedAt: null,
    stale: false,
    platform: null,
    evidenceCoverage: null,
    missingEvidenceReasons: [] as string[],
    hasMultipleSources: sourceEntries.length > 1,
    toggleSources: sourceEntries,
  };

  const explicitSourceId = normalizeKdProviderId(
    row.metricSources?.keywordDifficulty ?? selectedKey,
  );
  if (explicitSourceId !== "unknown") {
    const mangoolsMatch =
      explicitSourceId === "mangools" ? row.mangoolsDifficulty : null;
    const attrObs = inferAttributionKdProvider(row.attribution);
    return {
      ...base,
      sourceId: explicitSourceId,
      sourceLabel: KD_SOURCE_LABELS[explicitSourceId],
      updatedAt: mangoolsMatch?.updatedAt ?? attrObs.observedAt,
      rankUpdatedAt: mangoolsMatch?.rankUpdatedAt ?? null,
      stale: Boolean(mangoolsMatch?.stale),
      platform: mangoolsMatch?.platform ?? null,
      evidenceCoverage: mangoolsMatch?.evidenceCoverage ?? null,
      missingEvidenceReasons: mangoolsMatch?.missingEvidenceReasons ?? [],
    };
  }

  const fromSources =
    sourceEntries.find((e) => e.difficulty === rawValue) ?? sourceEntries[0];
  if (fromSources) {
    return {
      ...base,
      sourceId: fromSources.sourceId,
      sourceLabel: fromSources.label,
      updatedAt: fromSources.updatedAt,
    };
  }

  const inferred = inferAttributionKdProvider(row.attribution);
  return {
    ...base,
    sourceId: inferred.sourceId,
    sourceLabel: KD_SOURCE_LABELS[inferred.sourceId],
    updatedAt: inferred.observedAt,
  };
}

/**
 * Resolve verified KD value + provenance for a keyword row without fabricating
 * numbers or mislabeling unknown/historical DataForSEO values as SE Ranking.
 */
export function resolveRowKdProvenance(
  row: KdRowLike,
  activeSelectionKey?: string | null,
): ResolvedRowKdProvenance {
  const sourceEntries = buildSourceEntries(row);
  const selectedKey =
    activeSelectionKey ?? row.selectedDifficultySource ?? null;

  const selectedEntry = selectedKey
    ? (sourceEntries.find(
        (entry) =>
          entry.key === selectedKey ||
          entry.sourceId === normalizeKdProviderId(selectedKey),
      ) ?? null)
    : null;

  const isExplicitMangools =
    (selectedKey ? normalizeKdProviderId(selectedKey) === "mangools" : false) ||
    (row.mangoolsDifficulty?.difficulty != null &&
      row.keywordDifficulty === null);

  if (isExplicitMangools && row.mangoolsDifficulty) {
    return buildMangoolsProvenance(row, sourceEntries);
  }

  if (selectedEntry) {
    const mangoolsMatch =
      selectedEntry.sourceId === "mangools" ? row.mangoolsDifficulty : null;
    return {
      difficulty: selectedEntry.difficulty,
      sourceId: selectedEntry.sourceId,
      sourceLabel: selectedEntry.label,
      updatedAt: selectedEntry.updatedAt ?? mangoolsMatch?.updatedAt ?? null,
      rankUpdatedAt: mangoolsMatch?.rankUpdatedAt ?? null,
      stale: Boolean(mangoolsMatch?.stale),
      platform: mangoolsMatch?.platform ?? null,
      evidenceCoverage: mangoolsMatch?.evidenceCoverage ?? null,
      missingEvidenceReasons: mangoolsMatch?.missingEvidenceReasons ?? [],
      hasMultipleSources: sourceEntries.length > 1,
      toggleSources: sourceEntries,
    };
  }

  const rawValue =
    typeof row.keywordDifficulty === "number" &&
    Number.isFinite(row.keywordDifficulty)
      ? row.keywordDifficulty
      : (row.mangoolsDifficulty?.difficulty ?? null);

  if (rawValue === null) {
    return {
      difficulty: null,
      sourceId: "unknown",
      sourceLabel: KD_SOURCE_LABELS.unknown,
      updatedAt: null,
      rankUpdatedAt: null,
      stale: false,
      platform: null,
      evidenceCoverage: null,
      missingEvidenceReasons: [],
      hasMultipleSources: sourceEntries.length > 1,
      toggleSources: sourceEntries,
    };
  }

  return buildFallbackValueProvenance(
    row,
    rawValue,
    selectedKey,
    sourceEntries,
  );
}
