import { Info, Search } from "lucide-react";
import { getFieldError } from "@/client/lib/forms";
import {
  isResultLimit,
  normalizeKeywordMode,
} from "@/client/features/keywords/keywordSearchParams";
import { RESULT_LIMITS } from "@/client/features/keywords/keywordResearchTypes";
import { isLabsLocationCode } from "@/client/features/keywords/locations";
import { LocationSelect } from "@/client/components/LocationSelect";
import { useProjectMarket } from "@/client/features/projects/useProjectMarket";
import { getLanguageCode, resolveMarket } from "@/shared/keyword-locations";
import { getKeywordResearchCountry } from "@/shared/keyword-research-sources";
import type { KeywordResearchControllerState } from "./types";

type Props = {
  controller: KeywordResearchControllerState;
  projectId: string;
};

function getTextareaRows(value: string): number {
  const newlines = (value.match(/\n/g) ?? []).length;
  const lines = newlines + 1;
  return Math.min(6, Math.max(1, lines));
}

export function KeywordResearchSearchBar({ controller, projectId }: Props) {
  const { controlsForm, handleSearchSubmit } = controller;
  const project = useProjectMarket(projectId);

  return (
    <div className="card border border-base-300 bg-base-100">
      <div className="card-body gap-2">
        <form
          className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-start lg:gap-2"
          onSubmit={handleSearchSubmit}
        >
          <controlsForm.Field name="keyword">
            {(field) => {
              const keywordError = getFieldError(field.state.meta.errors);
              const rows = getTextareaRows(field.state.value);

              return (
                <label
                  className={`flex w-full lg:flex-1 lg:min-w-0 lg:max-w-md items-start gap-2 rounded-lg border bg-base-100 px-4 py-3 transition-colors focus-within:border-primary ${
                    keywordError ? "border-error" : "border-base-300"
                  }`}
                >
                  <Search className="mt-0.5 size-4 shrink-0 text-base-content/60" />
                  <textarea
                    dir="auto"
                    className="grow min-w-0 resize-none bg-transparent text-sm leading-6 outline-none placeholder:text-base-content/40"
                    rows={rows}
                    placeholder="Enter a keyword"
                    value={field.state.value}
                    onChange={(event) => field.handleChange(event.target.value)}
                    onKeyDown={(event) => {
                      // Enter submits. Shift+Enter inserts a newline, so
                      // researching several keywords at once means adding a
                      // line per keyword (or pasting newline-separated ones).
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        void controlsForm.handleSubmit();
                      }
                    }}
                  />
                </label>
              );
            }}
          </controlsForm.Field>

          <div className="grid grid-cols-2 gap-2 lg:contents">
            <controlsForm.Field name="locationCode">
              {(field) => (
                <LocationSelect
                  value={field.state.value}
                  onChange={(code) => field.handleChange(code)}
                  className="w-full lg:w-44 lg:shrink-0"
                />
              )}
            </controlsForm.Field>

            <controlsForm.Field name="resultLimit">
              {(field) => (
                <select
                  className="select select-bordered w-full lg:w-auto lg:shrink-0"
                  value={field.state.value}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    field.handleChange(isResultLimit(next) ? next : 150);
                  }}
                >
                  {RESULT_LIMITS.map((limit) => (
                    <option key={limit} value={limit}>
                      {limit} results
                    </option>
                  ))}
                </select>
              )}
            </controlsForm.Field>

            <controlsForm.Subscribe<number>
              selector={(state) => state.values.locationCode}
            >
              {(location: number) => {
                const language = project
                  ? resolveMarket({ locationCode: location }, project)
                      .languageCode
                  : getLanguageCode(location);
                const useSeRankingModes = Boolean(
                  getKeywordResearchCountry(location, language),
                );
                return (
                  <controlsForm.Field name="mode">
                    {(field) => (
                      <select
                        aria-label="Research mode"
                        className="select select-bordered col-span-2 w-full lg:w-auto lg:shrink-0"
                        value={field.state.value}
                        onChange={(event) =>
                          field.handleChange(
                            normalizeKeywordMode(event.target.value),
                          )
                        }
                      >
                        <option value="auto">Auto (Recommended)</option>
                        <option value="related">
                          {useSeRankingModes
                            ? "Related keywords"
                            : "Related searches (تم البحث أيضاً عن)"}
                        </option>
                        {useSeRankingModes ? (
                          <>
                            <option value="similar">Similar keywords</option>
                            <option value="longtail">Long-tail keywords</option>
                            <option value="questions">Question keywords</option>
                            {field.state.value === "suggestions" ||
                            field.state.value === "ideas" ? (
                              <option value={field.state.value}>
                                Similar keywords (saved search)
                              </option>
                            ) : null}
                          </>
                        ) : (
                          <>
                            <option value="suggestions">
                              Autocomplete suggestions
                            </option>
                            <option value="ideas">Keyword ideas</option>
                            {["similar", "longtail", "questions"].includes(
                              field.state.value,
                            ) ? (
                              <option value={field.state.value}>
                                SE Ranking discovery
                              </option>
                            ) : null}
                          </>
                        )}
                      </select>
                    )}
                  </controlsForm.Field>
                );
              }}
            </controlsForm.Subscribe>

            <button
              type="submit"
              className="btn btn-primary col-span-2 w-full px-6 lg:w-auto lg:shrink-0"
            >
              Search
            </button>
          </div>
        </form>
        <controlsForm.Field name="keyword">
          {(field) => {
            const keywordError = getFieldError(field.state.meta.errors);

            return keywordError ? (
              <p className="text-sm text-error">{keywordError}</p>
            ) : null;
          }}
        </controlsForm.Field>
        <controlsForm.Field name="locationCode">
          {(locationField) => {
            const locationCode = locationField.state.value;
            const languageCode = project
              ? resolveMarket({ locationCode }, project).languageCode
              : getLanguageCode(locationCode);
            if (getKeywordResearchCountry(locationCode, languageCode))
              return null;
            return isLabsLocationCode(locationCode) ? (
              <controlsForm.Field name="clickstream">
                {(field) => (
                  <div className="flex items-center gap-2">
                    <label className="label cursor-pointer justify-start gap-2 p-0">
                      <input
                        type="checkbox"
                        className="toggle toggle-sm toggle-primary"
                        checked={field.state.value}
                        onChange={(event) =>
                          field.handleChange(event.target.checked)
                        }
                      />
                      <span className="text-sm font-medium text-base-content/80">
                        Clickstream-refined volumes
                      </span>
                    </label>
                    <div
                      className="tooltip tooltip-right"
                      data-tip="Google reports one combined search volume for similar keywords (e.g. 'seo tool' and 'seo tools'). Turn this on to estimate each keyword's own volume. Costs 2x the credits."
                    >
                      <Info className="size-3.5 text-base-content/50" />
                    </div>
                  </div>
                )}
              </controlsForm.Field>
            ) : (
              <div
                className="flex items-start gap-2 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-sm text-base-content/80"
                role="status"
              >
                <Info className="mt-0.5 size-4 shrink-0 text-info" />
                <span>
                  Keyword data for this country comes from Google Ads — search
                  volume, CPC, and trends are available, but difficulty and
                  intent are not.
                </span>
              </div>
            );
          }}
        </controlsForm.Field>
      </div>
    </div>
  );
}
