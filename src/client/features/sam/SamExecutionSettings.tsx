import { useSyncExternalStore } from "react";
import { Globe, Layers, Settings2, Zap } from "lucide-react";
import {
  DEFAULT_SAM_EXECUTION_SETTINGS,
  samDatasetCoverageSchema,
  samExecutionProfileSchema,
  samExecutionSettingsSchema,
  samResearchModeSchema,
  type SamExecutionProfile,
  type SamExecutionSettings,
  type SamResearchMode,
} from "@/shared/samExecutionProfile";

const STORAGE_KEY = "openseo:sam:execution-settings";
const CHANGE_EVENT = "sam-execution-settings-change";
const defaultSnapshot = JSON.stringify(DEFAULT_SAM_EXECUTION_SETTINGS);
let inMemorySnapshot: string | undefined;

function readSnapshot(): string {
  if (inMemorySnapshot !== undefined) return inMemorySnapshot;
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? defaultSnapshot;
  } catch {
    return defaultSnapshot;
  }
}

function subscribe(onChange: () => void) {
  function handleStorage(event: StorageEvent) {
    if (event.key === STORAGE_KEY || event.key === null) onChange();
  }
  window.addEventListener("storage", handleStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function readSettings(snapshot: string): SamExecutionSettings {
  try {
    const parsed = samExecutionSettingsSchema.safeParse(JSON.parse(snapshot));
    return parsed.success ? parsed.data : DEFAULT_SAM_EXECUTION_SETTINGS;
  } catch {
    return DEFAULT_SAM_EXECUTION_SETTINGS;
  }
}

export function useSamExecutionSettings() {
  const snapshot = useSyncExternalStore(
    subscribe,
    readSnapshot,
    () => defaultSnapshot,
  );
  const settings = readSettings(snapshot);

  function updateSettings(changes: Partial<SamExecutionSettings>) {
    const next: SamExecutionSettings = {
      ...readSettings(readSnapshot()),
      ...changes,
    };
    const nextSnapshot = JSON.stringify(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, nextSnapshot);
      inMemorySnapshot = undefined;
    } catch {
      inMemorySnapshot = nextSnapshot;
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }

  return { settings, updateSettings };
}

const PROFILE_LABELS: Record<SamExecutionProfile, string> = {
  balanced: "Balanced",
  deep_research: "Deep Research",
  unlimited: "Unlimited",
};

const RESEARCH_MODE_LABELS: Record<SamResearchMode, string> = {
  connected_project: "Project",
  external_website: "External Website",
  hybrid: "Hybrid",
};

export function SamExecutionSettingsBar({
  settings,
  updateSettings,
  arabic,
}: {
  settings: SamExecutionSettings;
  updateSettings: (changes: Partial<SamExecutionSettings>) => void;
  arabic?: boolean;
}) {
  const needsTargetUrl =
    settings.researchMode === "external_website" ||
    settings.researchMode === "hybrid";

  return (
    <div
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-xs"
      data-testid="sam-execution-settings"
    >
      <label className="flex items-center gap-1" title="Execution profile">
        <Zap className="size-3 text-primary" />
        <span>{arabic ? "الوضع" : "Profile"}</span>
        <select
          aria-label="Execution profile"
          className="select select-xs w-auto"
          value={settings.profile}
          onChange={(event) => {
            const profile = samExecutionProfileSchema.parse(event.target.value);
            updateSettings({
              profile,
              autoContinue: profile !== "balanced",
            });
          }}
        >
          {(["balanced", "deep_research", "unlimited"] as const).map((p) => (
            <option key={p} value={p}>
              {PROFILE_LABELS[p]}
            </option>
          ))}
        </select>
      </label>

      <label className="flex items-center gap-1" title="Research mode">
        <Globe className="size-3 text-base-content/60" />
        <span>{arabic ? "البحث" : "Mode"}</span>
        <select
          aria-label="Research mode"
          className="select select-xs w-auto"
          value={settings.researchMode}
          onChange={(event) => {
            const researchMode = samResearchModeSchema.parse(
              event.target.value,
            );
            updateSettings({ researchMode });
          }}
        >
          {(["connected_project", "external_website", "hybrid"] as const).map(
            (mode) => (
              <option key={mode} value={mode}>
                {RESEARCH_MODE_LABELS[mode]}
              </option>
            ),
          )}
        </select>
      </label>

      {needsTargetUrl ? (
        <input
          type="url"
          dir="ltr"
          aria-label="Target website URL"
          placeholder="https://example.com"
          className="input input-xs w-44"
          value={settings.targetWebsite ?? ""}
          onChange={(event) =>
            updateSettings({ targetWebsite: event.target.value || null })
          }
        />
      ) : null}

      <label className="flex items-center gap-1" title="Dataset coverage">
        <Layers className="size-3 text-base-content/60" />
        <select
          aria-label="Dataset coverage"
          className="select select-xs w-auto"
          value={settings.datasetCoverage}
          onChange={(event) =>
            updateSettings({
              datasetCoverage: samDatasetCoverageSchema.parse(
                event.target.value,
              ),
            })
          }
        >
          <option value="standard">Standard rows</option>
          <option value="complete">Complete dataset</option>
        </select>
      </label>

      <label
        className="flex cursor-pointer items-center gap-1"
        title="Automatically continue multi-segment tasks without typing continue"
      >
        <input
          type="checkbox"
          className="checkbox checkbox-xs"
          checked={settings.autoContinue}
          onChange={(event) =>
            updateSettings({ autoContinue: event.target.checked })
          }
        />
        <span>{arabic ? "متابعة تلقائية" : "Auto-continue"}</span>
      </label>

      {settings.profile === "unlimited" ? (
        <span
          className="flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary"
          title="Unlimited removes artificial task duration/step/tool caps via checkpoints. Financial budgets still apply."
        >
          <Settings2 className="size-2.5" />
          {arabic
            ? "مهام غير محدودة (مع حوكمة التكلفة)"
            : "No task deadline · budgets enforced"}
        </span>
      ) : null}
    </div>
  );
}
