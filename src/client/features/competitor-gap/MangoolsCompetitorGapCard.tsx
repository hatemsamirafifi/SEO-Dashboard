/* eslint-disable eslint/complexity, eslint/max-lines, eslint/max-lines-per-function */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bookmark,
  CheckCircle2,
  Coins,
  Globe,
  Loader2,
  Plus,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  checkMangoolsCompetitorGapStatus,
  checkMangoolsCompetitorKeywordsStatus,
  fetchMangoolsCompetitorGap,
  fetchMangoolsCompetitorKeywords,
} from "@/serverFunctions/competitorGap";
import { saveKeywords } from "@/serverFunctions/keywords";
import { getMangoolsDifficultyMeta } from "@/server/lib/mangools/difficulty";

interface Props {
  projectId: string;
  initialDomain?: string;
  className?: string;
}

const MARKETS = [
  { id: 2818, name: "Egypt (مصر)", code: "EG" },
  { id: 2682, name: "Saudi Arabia (المملكة العربية السعودية)", code: "SA" },
];

export function MangoolsCompetitorGapCard({
  projectId,
  initialDomain = "",
  className = "",
}: Props) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"gap" | "competitor_keywords">("gap");

  // Shared market
  const [locationId, setLocationId] = useState(2818);

  // Keyword Gap state
  const [targetDomain, setTargetDomain] = useState(initialDomain);
  const [competitorInput, setCompetitorInput] = useState("");
  const [competitorDomains, setCompetitorDomains] = useState<string[]>([]);
  const [isGapConfirmOpen, setIsGapConfirmOpen] = useState(false);
  const [selectedFilter, setSelectedFilter] = useState<
    "all" | "high" | "medium" | "low"
  >("all");

  // Competitor Keywords state
  const [compKwDomain, setCompKwDomain] = useState("");
  const [isCompKwConfirmOpen, setIsCompKwConfirmOpen] = useState(false);

  // Immutable saved keyword set override
  const [savingKeyword, setSavingKeyword] = useState<string | null>(null);
  const [savedOverrides, setSavedOverrides] = useState<Set<string>>(
    () => new Set(),
  );

  // Status checks ONLY run when inputs are populated (zero upstream calls on initial page open)
  const gapStatusQuery = useQuery({
    queryKey: [
      "mangools-gap-status",
      projectId,
      targetDomain,
      competitorDomains,
      locationId,
    ],
    queryFn: () =>
      checkMangoolsCompetitorGapStatus({
        data: {
          projectId,
          targetDomain: targetDomain || undefined,
          competitorDomains,
          locationId,
        },
      }),
    enabled:
      Boolean(projectId) && mode === "gap" && competitorDomains.length > 0,
  });

  const compKwStatusQuery = useQuery({
    queryKey: [
      "mangools-compkw-status",
      projectId,
      compKwDomain.trim().toLowerCase(),
      locationId,
    ],
    queryFn: () =>
      checkMangoolsCompetitorKeywordsStatus({
        data: {
          projectId,
          domain: compKwDomain.trim().toLowerCase(),
          locationId,
        },
      }),
    enabled:
      Boolean(projectId) &&
      mode === "competitor_keywords" &&
      compKwDomain.trim().length > 2,
  });

  const gapMutation = useMutation({
    mutationFn: async (input: { confirmedByUser: boolean }) => {
      let token: string | undefined;
      if (input.confirmedByUser) {
        const freshStatus = gapStatusQuery.data?.confirmationToken
          ? gapStatusQuery.data
          : await checkMangoolsCompetitorGapStatus({
              data: {
                projectId,
                targetDomain: targetDomain || undefined,
                competitorDomains,
                locationId,
              },
            });
        token = freshStatus.confirmationToken ?? undefined;
      }
      return fetchMangoolsCompetitorGap({
        data: {
          projectId,
          targetDomain: targetDomain || undefined,
          competitorDomains,
          locationId,
          confirmedByUser: input.confirmedByUser,
          confirmationToken: token,
        },
      });
    },
    onSuccess: (res) => {
      if (res.confirmationRequired) {
        setIsGapConfirmOpen(true);
      } else if (res.ok && res.data) {
        setIsGapConfirmOpen(false);
        void queryClient.invalidateQueries({
          queryKey: ["mangools-gap-status"],
        });
        toast.success(
          res.isFromCache
            ? "Loaded cached Keyword Gap analysis (0 credits)"
            : `Keyword Gap analysis completed (${competitorDomains.length} credits consumed)`,
        );
      } else if (res.error) {
        setIsGapConfirmOpen(false);
        toast.error(`Analysis failed: ${res.error}`);
      }
    },
    onError: (err) => {
      setIsGapConfirmOpen(false);
      toast.error(
        err instanceof Error ? err.message : "Keyword Gap lookup failed",
      );
    },
  });

  const compKwMutation = useMutation({
    mutationFn: async (input: { confirmedByUser: boolean }) => {
      const domainClean = compKwDomain.trim().toLowerCase();
      let token: string | undefined;
      if (input.confirmedByUser) {
        const freshStatus = compKwStatusQuery.data?.confirmationToken
          ? compKwStatusQuery.data
          : await checkMangoolsCompetitorKeywordsStatus({
              data: { projectId, domain: domainClean, locationId },
            });
        token = freshStatus.confirmationToken ?? undefined;
      }
      return fetchMangoolsCompetitorKeywords({
        data: {
          projectId,
          domain: domainClean,
          locationId,
          confirmedByUser: input.confirmedByUser,
          confirmationToken: token,
        },
      });
    },
    onSuccess: (res) => {
      if (res.confirmationRequired) {
        setIsCompKwConfirmOpen(true);
      } else if (res.ok && res.data) {
        setIsCompKwConfirmOpen(false);
        void queryClient.invalidateQueries({
          queryKey: ["mangools-compkw-status"],
        });
        toast.success(
          res.isFromCache
            ? "Loaded cached Competitor Keywords (0 credits)"
            : "Competitor Keywords loaded (1 keyword credit verified)",
        );
      } else if (res.error) {
        setIsCompKwConfirmOpen(false);
        toast.error(`Competitor Keywords failed: ${res.error}`);
      }
    },
    onError: (err) => {
      setIsCompKwConfirmOpen(false);
      toast.error(
        err instanceof Error
          ? err.message
          : "Competitor Keywords lookup failed",
      );
    },
  });

  const handleSaveKeyword = async (kw: string) => {
    try {
      setSavingKeyword(kw);
      await saveKeywords({
        data: {
          projectId,
          keywords: [kw],
          locationCode: locationId,
          languageCode: "ar",
        },
      });
      setSavedOverrides((prev) => {
        const next = new Set(prev);
        next.add(kw.trim().toLowerCase());
        return next;
      });
      toast.success(`Keyword "${kw}" saved to project.`);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to save keyword",
      );
    } finally {
      setSavingKeyword(null);
    }
  };

  const maxAllowed = gapStatusQuery.data?.maxCompetitorsAllowed ?? 5;

  const handleAddCompetitor = () => {
    const clean = competitorInput
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "");
    if (!clean) return;
    if (competitorDomains.includes(clean)) {
      toast.error("Competitor domain already added");
      return;
    }
    if (competitorDomains.length >= maxAllowed) {
      toast.error(`Maximum ${maxAllowed} competitors allowed per analysis`);
      return;
    }
    setCompetitorDomains([...competitorDomains, clean]);
    setCompetitorInput("");
  };

  const handleRemoveCompetitor = (domain: string) => {
    setCompetitorDomains(competitorDomains.filter((d) => d !== domain));
  };

  const gapData = gapMutation.data?.data;
  const filteredGapKeywords = (gapData?.keywords ?? []).filter((item) => {
    if (selectedFilter === "all") return true;
    return item.priority === selectedFilter;
  });

  const compKwData = compKwMutation.data?.data;
  const estimatedGapCredits = Math.max(1, competitorDomains.length);

  return (
    <div
      className={`rounded-2xl border border-base-300 bg-base-100 p-4 sm:p-5 md:p-6 shadow-sm transition-all min-w-0 ${className}`}
      data-testid="mangools-competitor-research-card"
    >
      {/* Header + Sub-mode switcher */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-base-200 pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="badge badge-warning badge-sm font-semibold uppercase tracking-wider">
              Mangools
            </span>
            <h2 className="text-lg font-bold">
              Competitor Research &amp; Keyword Gap
            </h2>
          </div>
          <p className="text-xs text-base-content/70 mt-1">
            Inspect competitor ranking keywords or uncover multi-competitor
            keyword gaps in Egypt &amp; Saudi Arabia.
          </p>
        </div>

        <div className="join shrink-0">
          <button
            type="button"
            className={`join-item btn btn-xs sm:btn-sm ${
              mode === "gap" ? "btn-primary" : "btn-ghost"
            }`}
            onClick={() => setMode("gap")}
            data-testid="mangools-tab-keyword-gap"
          >
            Keyword Gap
          </button>
          <button
            type="button"
            className={`join-item btn btn-xs sm:btn-sm ${
              mode === "competitor_keywords" ? "btn-primary" : "btn-ghost"
            }`}
            onClick={() => setMode("competitor_keywords")}
            data-testid="mangools-tab-competitor-keywords"
          >
            Competitor Keywords
          </button>
        </div>
      </div>

      {/* Mode 1: Keyword Gap */}
      {mode === "gap" ? (
        <>
          <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-4 min-w-0">
              <label className="label text-xs font-semibold uppercase text-base-content/70">
                Project Domain (Target)
              </label>
              <div className="input input-bordered input-sm flex items-center gap-2 w-full">
                <Globe className="size-4 text-base-content/50 shrink-0" />
                <input
                  type="text"
                  className="grow min-w-0"
                  placeholder="e.g. mysite.com"
                  value={targetDomain}
                  onChange={(e) => setTargetDomain(e.target.value)}
                  data-testid="gap-target-domain-input"
                />
              </div>
            </div>

            <div className="lg:col-span-3 min-w-0">
              <label className="label text-xs font-semibold uppercase text-base-content/70">
                Target Market
              </label>
              <select
                className="select select-bordered select-sm w-full pe-9"
                value={locationId}
                onChange={(e) => setLocationId(Number(e.target.value))}
              >
                {MARKETS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-5 min-w-0">
              <label className="label text-xs font-semibold uppercase text-base-content/70">
                Competitor Domains (Up to {maxAllowed})
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  className="input input-bordered input-sm grow min-w-0"
                  placeholder="e.g. competitor.com"
                  value={competitorInput}
                  onChange={(e) => setCompetitorInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddCompetitor();
                    }
                  }}
                  data-testid="gap-competitor-input"
                />
                <button
                  type="button"
                  className="btn btn-outline btn-sm gap-1 shrink-0"
                  onClick={handleAddCompetitor}
                  disabled={
                    competitorDomains.length >= maxAllowed ||
                    !competitorInput.trim()
                  }
                  data-testid="gap-add-competitor-btn"
                >
                  <Plus className="size-3.5" />
                  Add
                </button>
              </div>
            </div>
          </div>

          {competitorDomains.length > 0 ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-xs text-base-content/60 font-medium">
                Selected competitors:
              </span>
              {competitorDomains.map((dom) => (
                <span
                  key={dom}
                  className="badge badge-neutral badge-sm gap-1.5 py-2.5 px-3 font-mono text-xs"
                >
                  {dom}
                  <button
                    type="button"
                    className="opacity-70 hover:opacity-100"
                    onClick={() => handleRemoveCompetitor(dom)}
                    title="Remove competitor"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <div className="mt-3 rounded-lg border border-dashed border-base-300 p-3 text-center text-xs text-base-content/60">
              Add at least 1 competitor domain to uncover keyword gaps.
            </div>
          )}

          <div className="mt-5 flex flex-col gap-3 rounded-xl bg-base-200/50 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5 text-xs text-base-content/80">
              <Coins className="size-4 text-warning shrink-0" />
              <span>
                Estimated Credit Cost:{" "}
                <strong>
                  {competitorDomains.length}{" "}
                  {competitorDomains.length === 1
                    ? "Keyword Lookup"
                    : "Keyword Lookups"}
                </strong>{" "}
                (1 credit per competitor domain analyzed).
                {gapStatusQuery.data?.remainingCredits !== undefined
                  ? ` · Available: ${gapStatusQuery.data.remainingCredits}`
                  : ""}
              </span>
            </div>

            <button
              type="button"
              className="btn btn-primary btn-sm gap-2 shrink-0"
              onClick={() => gapMutation.mutate({ confirmedByUser: false })}
              disabled={competitorDomains.length === 0 || gapMutation.isPending}
              data-testid="gap-analyze-btn"
            >
              {gapMutation.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Sparkles className="size-3.5" />
              )}
              Analyze Keyword Gap
            </button>
          </div>

          {isGapConfirmOpen ? (
            <div className="modal modal-open">
              <div className="modal-box">
                <h3 className="text-base font-bold flex items-center gap-2">
                  <Coins className="size-5 text-warning" />
                  Confirm Credit Consumption
                </h3>
                <p className="py-4 text-sm text-base-content/80">
                  Running this Keyword Gap analysis across{" "}
                  <strong>{competitorDomains.length} competitors</strong> will
                  consume{" "}
                  <strong>{estimatedGapCredits} Keyword Lookup credits</strong>{" "}
                  from your Mangools quota pool.
                </p>
                <div className="bg-base-200 rounded-lg p-3 text-xs space-y-1">
                  <div>
                    <strong>Target Domain:</strong>{" "}
                    {targetDomain || "Project Default"}
                  </div>
                  <div>
                    <strong>Competitors:</strong> {competitorDomains.join(", ")}
                  </div>
                  <div>
                    <strong>Market:</strong>{" "}
                    {MARKETS.find((m) => m.id === locationId)?.name}
                  </div>
                </div>
                <div className="modal-action">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setIsGapConfirmOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm gap-2"
                    onClick={() =>
                      gapMutation.mutate({ confirmedByUser: true })
                    }
                    disabled={gapMutation.isPending}
                    data-testid="gap-confirm-spend-btn"
                  >
                    {gapMutation.isPending ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="size-3.5" />
                    )}
                    Confirm &amp; Spend {estimatedGapCredits} Credits
                  </button>
                </div>
              </div>
              <div
                className="modal-backdrop"
                onClick={() => setIsGapConfirmOpen(false)}
              />
            </div>
          ) : null}

          {gapData ? (
            <div className="mt-6 border-t border-base-200 pt-5 space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="font-bold text-sm">
                    Opportunity Keywords ({gapData.keywords.length})
                  </h3>
                  <p className="text-xs text-base-content/70">
                    Keywords where competitors rank and your domain is missing
                    or trailing.
                  </p>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  {(["all", "high", "medium", "low"] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      className={`btn btn-xs ${
                        selectedFilter === lvl
                          ? "btn-primary font-bold"
                          : "btn-ghost text-base-content/70"
                      }`}
                      onClick={() => setSelectedFilter(lvl)}
                    >
                      {lvl.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-base-200">
                <table className="table table-xs md:table-sm w-full">
                  <thead className="bg-base-200/60 text-xs">
                    <tr>
                      <th>Keyword</th>
                      <th>Priority</th>
                      <th className="text-right">Volume</th>
                      <th className="text-right">KD</th>
                      <th>Your Position</th>
                      <th>Competitors</th>
                      <th className="text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredGapKeywords.map((item) => {
                      const isSaved =
                        item.alreadySaved ||
                        savedOverrides.has(item.keyword.trim().toLowerCase());
                      return (
                        <tr key={item.keyword} className="hover:bg-base-200/30">
                          <td className="font-medium">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span>
                                <bdi>{item.keyword}</bdi>
                              </span>
                              {isSaved ? (
                                <span className="badge badge-ghost badge-xs text-info">
                                  Saved
                                </span>
                              ) : null}
                              {item.inRankTracking ? (
                                <span className="badge badge-ghost badge-xs text-success">
                                  Tracked
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td>
                            <span
                              className={`badge badge-xs font-semibold uppercase ${
                                item.priority === "high"
                                  ? "badge-success text-success-content"
                                  : item.priority === "medium"
                                    ? "badge-warning text-warning-content"
                                    : "badge-ghost"
                              }`}
                            >
                              {item.priority}
                            </span>
                          </td>
                          <td className="text-right font-mono">
                            {item.searchVolume?.toLocaleString() ?? "—"}
                          </td>
                          <td className="text-right font-mono font-medium">
                            {item.keywordDifficulty != null
                              ? `${item.keywordDifficulty} (${getMangoolsDifficultyMeta(item.keywordDifficulty).label})`
                              : "—"}
                          </td>
                          <td>
                            {item.targetPosition != null ? (
                              <span className="font-mono text-xs font-semibold">
                                #{item.targetPosition}
                              </span>
                            ) : (
                              <span className="badge badge-error badge-outline badge-xs">
                                Unranked
                              </span>
                            )}
                          </td>
                          <td>
                            <div className="flex flex-wrap gap-1">
                              {Object.entries(item.competitorPositions).map(
                                ([comp, pos]) => (
                                  <span
                                    key={comp}
                                    className="badge badge-neutral badge-xs font-mono"
                                  >
                                    {comp}: #{pos}
                                  </span>
                                ),
                              )}
                            </div>
                          </td>
                          <td className="text-right">
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs gap-1"
                              onClick={() => handleSaveKeyword(item.keyword)}
                              disabled={
                                isSaved || savingKeyword === item.keyword
                              }
                            >
                              {savingKeyword === item.keyword ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <Bookmark className="size-3" />
                              )}
                              {isSaved ? "Saved" : "Save"}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      ) : (
        /* Mode 2: Competitor Keywords */
        <>
          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-12">
            <div className="sm:col-span-7 min-w-0">
              <label className="label text-xs font-semibold uppercase text-base-content/70">
                Competitor Domain
              </label>
              <div className="input input-bordered input-sm flex items-center gap-2 w-full">
                <Search className="size-4 text-base-content/50 shrink-0" />
                <input
                  type="text"
                  className="grow min-w-0"
                  placeholder="e.g. turf-egypt.com"
                  value={compKwDomain}
                  onChange={(e) => setCompKwDomain(e.target.value)}
                  data-testid="compkw-domain-input"
                />
              </div>
            </div>

            <div className="sm:col-span-5 min-w-0">
              <label className="label text-xs font-semibold uppercase text-base-content/70">
                Target Market
              </label>
              <select
                className="select select-bordered select-sm w-full pe-9"
                value={locationId}
                onChange={(e) => setLocationId(Number(e.target.value))}
              >
                {MARKETS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="mt-5 flex flex-col gap-3 rounded-xl bg-base-200/50 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5 text-xs text-base-content/80">
              <Coins className="size-4 text-warning shrink-0" />
              <span>
                Estimated Credit Cost: <strong>1 Keyword Lookup Credit</strong>
                {compKwStatusQuery.data?.remainingCredits !== undefined
                  ? ` · Available: ${compKwStatusQuery.data.remainingCredits}`
                  : ""}
              </span>
            </div>

            <button
              type="button"
              className="btn btn-primary btn-sm gap-2 shrink-0"
              onClick={() => compKwMutation.mutate({ confirmedByUser: false })}
              disabled={!compKwDomain.trim() || compKwMutation.isPending}
              data-testid="compkw-fetch-btn"
            >
              {compKwMutation.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Sparkles className="size-3.5" />
              )}
              Fetch Competitor Keywords
            </button>
          </div>

          {isCompKwConfirmOpen ? (
            <div className="modal modal-open">
              <div className="modal-box">
                <h3 className="text-base font-bold flex items-center gap-2">
                  <Coins className="size-5 text-warning" />
                  Confirm Competitor Keywords Lookup
                </h3>
                <p className="py-4 text-sm text-base-content/80">
                  Fetching organic keywords for{" "}
                  <strong>{compKwDomain.trim().toLowerCase()}</strong> will
                  consume <strong>1 Keyword Lookup credit</strong>.
                </p>
                <div className="modal-action">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setIsCompKwConfirmOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm gap-2"
                    onClick={() =>
                      compKwMutation.mutate({ confirmedByUser: true })
                    }
                    disabled={compKwMutation.isPending}
                    data-testid="compkw-confirm-spend-btn"
                  >
                    {compKwMutation.isPending ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="size-3.5" />
                    )}
                    Confirm &amp; Spend 1 Credit
                  </button>
                </div>
              </div>
              <div
                className="modal-backdrop"
                onClick={() => setIsCompKwConfirmOpen(false)}
              />
            </div>
          ) : null}

          {compKwData ? (
            <div className="mt-6 border-t border-base-200 pt-5 space-y-3">
              <h3 className="font-bold text-sm">
                Ranked Keywords for {compKwData.domain} (
                {compKwData.keywords.length})
              </h3>
              <div className="overflow-x-auto rounded-xl border border-base-200">
                <table className="table table-xs md:table-sm w-full">
                  <thead className="bg-base-200/60 text-xs">
                    <tr>
                      <th>Keyword</th>
                      <th className="text-right">Pos</th>
                      <th className="text-right">Volume</th>
                      <th className="text-right">KD</th>
                      <th className="text-right">CPC</th>
                      <th className="text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compKwData.keywords.map((item) => {
                      const isSaved =
                        item.alreadySaved ||
                        savedOverrides.has(item.keyword.trim().toLowerCase());
                      return (
                        <tr
                          key={`${item.keyword}-${item.position}`}
                          className="hover:bg-base-200/30"
                        >
                          <td className="font-medium">
                            <div className="min-w-0">
                              <bdi>{item.keyword}</bdi>
                              {item.url ? (
                                <span className="block text-[10px] text-base-content/50 truncate max-w-xs">
                                  {item.url}
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className="text-right font-mono font-semibold">
                            #{item.position}
                          </td>
                          <td className="text-right font-mono">
                            {item.searchVolume?.toLocaleString() ?? "—"}
                          </td>
                          <td className="text-right font-mono">
                            {item.keywordDifficulty != null
                              ? `${item.keywordDifficulty} (${getMangoolsDifficultyMeta(item.keywordDifficulty).label})`
                              : "—"}
                          </td>
                          <td className="text-right font-mono">
                            {item.cpc != null ? `$${item.cpc.toFixed(2)}` : "—"}
                          </td>
                          <td className="text-right">
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs gap-1"
                              onClick={() => handleSaveKeyword(item.keyword)}
                              disabled={
                                isSaved || savingKeyword === item.keyword
                              }
                            >
                              {savingKeyword === item.keyword ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <Bookmark className="size-3" />
                              )}
                              {isSaved ? "Saved" : "Save"}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
