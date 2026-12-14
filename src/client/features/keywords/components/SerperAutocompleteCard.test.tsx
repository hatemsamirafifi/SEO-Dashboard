/* eslint-disable eslint/max-lines */
import { beforeEach, describe, expect, it, vi } from "vitest";

const queryMocks = vi.hoisted(() => ({
  configsData: [] as Array<unknown>,
}));

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn(), env: {} }));
beforeEach(() => {
  queryMocks.configsData = [];
});
vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({
    isPending: false,
    mutate: () => undefined,
    mutateAsync: async () => undefined,
  }),
  useQuery: () => ({
    isPending: false,
    isError: false,
    data: queryMocks.configsData as never,
  }),
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
}));
vi.mock("@/serverFunctions/keywords", () => ({
  checkSerperDiscoveryStatusFn: vi.fn(),
  getUnifiedCachedKeywordsFn: vi.fn(),
  runSerperAutocompleteDiscoveryFn: vi.fn(),
  saveKeywords: vi.fn(),
}));
vi.mock("@/serverFunctions/keyword-enrichment", () => ({
  saveKeywordRelevanceOverrideFn: vi.fn(),
}));
vi.mock("@/serverFunctions/rank-tracking", () => ({
  getRankTrackingConfigs: vi.fn(),
  addTrackingKeywords: vi.fn(),
}));

import { renderToStaticMarkup } from "react-dom/server";
import { SerperAutocompleteCard } from "./SerperAutocompleteCard";
import { SerperBulkActionsBar } from "./SerperBulkActionsBar";
import { shouldConsumeEnrichRequest } from "./BulkEnrichmentPanel";
import { SerperCardControls } from "./SerperCardControls";
import { SerpDiscoveryInsightsPanel } from "./SerpDiscoveryInsightsPanel";
import { RankTrackingConfigChooser } from "./SerperRankTracking";
import { LOCATION_OPTIONS } from "@/shared/keyword-locations";

const noop = () => undefined;

beforeEach(() => {
  queryMocks.configsData = [];
});

function renderCard() {
  return renderToStaticMarkup(
    <SerperAutocompleteCard
      projectId="proj_a"
      initialKeyword="إنشاء ملاعب صناعية"
      initialLocationCode={2818}
    />,
  );
}

describe("SerperAutocompleteCard (Phase A card shell, static markup)", () => {
  it("renders the responsive controls and RTL/LTR-neutral container", () => {
    const html = renderCard();
    expect(html).toContain('data-testid="serper-autocomplete-card"');
    expect(html).toContain('dir="auto"');
    expect(html).toContain("min-w-0");
    expect(html).toContain("p-4 sm:p-5");
    // With no rows yet, no table/bulk bar is rendered:
    expect(html).not.toContain('data-testid="serper-bulk-actions"');
    expect(html).not.toContain('data-testid="serper-keywords-table"');
  });

  it("keeps the seed keyword input dir-aware and language options intact", () => {
    const html = renderCard();
    expect(html).toContain("Arabic (ar)");
    expect(html).toContain("English (en)");
  });
});

describe("SerperBulkActionsBar (select-all, bulk save, bulk tracking)", () => {
  const base = {
    allVisibleSelected: false,
    isSaving: false,
    isTrackingPending: false,
    onToggleSelectAll: noop,
    onSaveSelected: noop,
    onTrackSelected: noop,
    onClearSelection: noop,
    hasAnyActiveConfig: undefined as boolean | undefined,
    marketLabel: "Egypt (2818) · ar",
  };

  it("shows 'Select all visible' and hides mutation buttons with no selection", () => {
    const html = renderToStaticMarkup(
      <SerperBulkActionsBar {...base} selectedCount={0} />,
    );
    expect(html).toContain("Select all visible");
    expect(html).not.toContain("Save Selected");
    expect(html).not.toContain("Add Selected to Rank Tracking");
    expect(html).not.toContain("Clear selection");
  });

  it("shows bulk Save Selected / tracking / clear with a non-empty selection", () => {
    const html = renderToStaticMarkup(
      <SerperBulkActionsBar {...base} selectedCount={3} />,
    );
    expect(html).toContain("3 selected");
    expect(html).toContain("Save Selected (3)");
    expect(html).toContain("Add Selected to Rank Tracking");
    expect(html).toContain("Clear selection");
    expect(html).toContain('data-testid="serper-bulk-save"');
    expect(html).toContain('data-testid="serper-bulk-track"');
  });

  it("flips label to 'Deselect all visible' when everything is selected", () => {
    const html = renderToStaticMarkup(
      <SerperBulkActionsBar {...base} selectedCount={2} allVisibleSelected />,
    );
    expect(html).toContain("Deselect all visible");
  });

  it("renders a clear non-destructive notice when no rank-tracking config exists", () => {
    const html = renderToStaticMarkup(
      <SerperBulkActionsBar
        {...base}
        selectedCount={0}
        hasAnyActiveConfig={false}
      />,
    );
    expect(html).toContain(
      "No rank-tracking config exists for Egypt (2818) · ar",
    );
    expect(html).toContain("nothing was changed");
  });
});

describe("RankTrackingConfigChooser (multi-config picker)", () => {
  it("is an accessible dialog listing configs with device scopes", () => {
    const html = renderToStaticMarkup(
      <RankTrackingConfigChooser
        keywords={["seo tips"]}
        configs={[
          {
            configId: "cfg_a",
            domain: "one.example.com",
            devices: "desktop",
            locationCode: 2818,
            languageCode: "ar",
          },
          {
            configId: "cfg_b",
            domain: "two.example.com",
            devices: "mobile",
            locationCode: 2818,
            languageCode: "ar",
          },
        ]}
        locationLabel="Egypt (2818) · ar"
        onPick={noop}
        onClose={noop}
        isPending={false}
      />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain("Choose a config to track");
    expect(html).toContain("1 keyword");
    expect(html).toContain("Desktop</span>");
    expect(html).toContain("Mobile</span>");
    expect(html).toContain('data-testid="rank-tracking-chooser-cfg_a"');
    expect(html).toContain("Cancel");
  });
});

describe("SerperCardControls responsive markup", () => {
  it("keeps the query input full-width on mobile with min-w-0", () => {
    const html = renderToStaticMarkup(
      <SerperCardControls
        fetchedAt={null}
        fromCache={false}
        creditsConsumed={null}
        query="إنشاء ملاعب صناعية"
        locationCode={2818}
        languageCode="ar"
        isChecking={false}
        isAssembling={false}
        onQueryChange={noop}
        onLocationChange={noop}
        onLanguageChange={noop}
        onCheck={noop}
        onAssembleCached={noop}
      />,
    );
    expect(html).toContain("min-w-0");
    expect(html).toContain("w-full sm:w-44");
    expect(html).toContain("w-full sm:w-32");
  });
});

describe("SerpDiscoveryInsightsPanel responsive markup", () => {
  it("stacks the evidence panels on mobile", () => {
    const html = renderToStaticMarkup(
      <SerpDiscoveryInsightsPanel
        seedEvidence={null}
        relatedSearches={[]}
        peopleAlsoAsk={[]}
        hasCachedSerp
      />,
    );
    expect(html).toContain("grid gap-3 md:grid-cols-2");
  });
});

describe("shouldConsumeEnrichRequest (0-credit preview trigger)", () => {
  it("consumes each nonce exactly once and skips empty selections", () => {
    expect(shouldConsumeEnrichRequest({ keywords: ["kw"], nonce: 1 }, -1)).toBe(
      true,
    );
    expect(shouldConsumeEnrichRequest({ keywords: ["kw"], nonce: 1 }, 1)).toBe(
      false,
    );
    expect(shouldConsumeEnrichRequest({ keywords: [], nonce: 2 }, -1)).toBe(
      false,
    );
  });
});

describe("Phase A preconditions (market sanity)", () => {
  it("Egypt (2818) exists in the location options for market labels", () => {
    expect(LOCATION_OPTIONS.find((option) => option.code === 2818)?.label).toBe(
      "Egypt",
    );
  });
});
