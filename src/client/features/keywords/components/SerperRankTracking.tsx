import { Crosshair } from "lucide-react";
import { MAX_TRACKED_KEYWORD_LENGTH } from "@/shared/rank-tracking";

export type SerperRankTrackingConfigSummary = {
  configId: string;
  domain: string;
  devices: "both" | "desktop" | "mobile";
  locationCode: number;
  languageCode: string;
};

export type RankTrackingTargetResolution =
  | { kind: "unambiguous"; configId: string; domain: string; devices: string }
  | { kind: "multiple"; configs: SerperRankTrackingConfigSummary[] }
  | { kind: "none" };

/**
 * Scope-aware target resolution for "Add to Rank Tracking": only ACTIVE
 * configs matching the exact (locationCode, languageCode) market count.
 * Exactly one match → add directly; several → let the user pick; none → the
 * UI explains that nothing exists yet (non-destructive, nothing is changed).
 */
export function resolveRankTrackingTarget(
  configs: ReadonlyArray<SerperRankTrackingConfigSummary>,
  locationCode: number,
  languageCode: string,
): RankTrackingTargetResolution {
  const matches = configs.filter(
    (config) =>
      config.locationCode === locationCode &&
      config.languageCode.trim().toLowerCase() ===
        languageCode.trim().toLowerCase(),
  );
  if (matches.length === 1) {
    const [config] = matches;
    return {
      kind: "unambiguous",
      configId: config.configId,
      domain: config.domain,
      devices:
        config.devices === "both"
          ? "Desktop + Mobile"
          : config.devices === "desktop"
            ? "Desktop"
            : "Mobile",
    };
  }
  if (matches.length > 1) return { kind: "multiple", configs: matches };
  return { kind: "none" };
}

/** Rank tracking rejects keywords longer than 200 chars — skip up-front. */
export function sanitizeTrackingKeywords(keywords: readonly string[]): {
  usable: string[];
  skipped: number;
} {
  const usable: string[] = [];
  let skipped = 0;
  for (const keyword of keywords) {
    if (keyword.trim().length > MAX_TRACKED_KEYWORD_LENGTH) {
      skipped += 1;
      continue;
    }
    if (!usable.includes(keyword)) usable.push(keyword);
  }
  return { usable, skipped };
}

export function RankTrackingConfigChooser({
  keywords,
  configs,
  locationLabel,
  onPick,
  onClose,
  isPending,
}: {
  keywords: string[];
  configs: SerperRankTrackingConfigSummary[];
  locationLabel: string;
  onPick: (configId: string, domain: string) => void;
  onClose: () => void;
  isPending: boolean;
}) {
  return (
    <div
      className="modal modal-open"
      role="dialog"
      aria-modal="true"
      aria-label="Choose a rank-tracking configuration"
      data-testid="rank-tracking-config-chooser"
    >
      <div className="modal-box max-w-md space-y-3">
        <div className="flex items-center gap-2">
          <Crosshair className="size-4 text-primary" aria-hidden="true" />
          <h3 className="font-bold text-sm">Choose a config to track</h3>
        </div>
        <p className="text-xs text-base-content/70">
          {keywords.length} keyword{keywords.length === 1 ? "" : "s"} ·{" "}
          {locationLabel}. Several active configs match this market — pick one.
        </p>
        <ul className="space-y-1.5">
          {configs.map((config) => (
            <li key={config.configId}>
              <button
                type="button"
                className="btn btn-outline btn-sm w-full justify-between gap-2"
                disabled={isPending}
                onClick={() => onPick(config.configId, config.domain)}
                data-testid={`rank-tracking-chooser-${config.configId}`}
              >
                <span className="min-w-0 truncate text-start">
                  <bdi>{config.domain}</bdi>
                </span>
                <span className="badge badge-ghost badge-xs shrink-0">
                  {config.devices === "both"
                    ? "Desktop + Mobile"
                    : config.devices === "desktop"
                      ? "Desktop"
                      : "Mobile"}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="modal-action">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            disabled={isPending}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
