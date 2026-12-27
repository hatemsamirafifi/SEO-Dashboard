import { Loader2, PauseCircle, PlayCircle, Square } from "lucide-react";
import type {
  SamTaskPublicSnapshot,
  SamTaskStageKey,
} from "@/shared/samTaskState";

const STAGE_LABELS: Record<SamTaskStageKey, { en: string; ar: string }> = {
  planning: { en: "Planning the research", ar: "التخطيط للبحث" },
  inspecting_website: {
    en: "Inspecting the target website",
    ar: "فحص الموقع المستهدف",
  },
  discovering_competitors: {
    en: "Discovering competitors",
    ar: "اكتشاف المنافسين",
  },
  researching_keywords: {
    en: "Researching keywords",
    ar: "بحث الكلمات المفتاحية",
  },
  processing_dataset: {
    en: "Processing available records",
    ar: "معالجة جميع السجلات المتاحة",
  },
  analyzing_evidence: { en: "Analyzing evidence", ar: "تحليل الأدلة" },
  generating_brief: {
    en: "Generating content brief",
    ar: "إعداد موجز المحتوى",
  },
  writing_article: { en: "Writing article", ar: "كتابة المقال" },
  reviewing_quality: { en: "Reviewing SEO quality", ar: "مراجعة جودة السيو" },
  resuming_checkpoint: {
    en: "Resuming from checkpoint",
    ar: "الاستئناف من نقطة الحفظ",
  },
  preparing_deliverables: {
    en: "Preparing final deliverables",
    ar: "إعداد المخرجات النهائية",
  },
};

export function SamResearchProgress({
  task,
  arabic,
  onCancel,
  onResume,
}: {
  task: SamTaskPublicSnapshot | null;
  arabic: boolean;
  onCancel?: () => void;
  onResume?: () => void;
}) {
  if (!task) return null;
  const stageLabel =
    STAGE_LABELS[task.stageKey]?.[arabic ? "ar" : "en"] ?? task.stageKey;
  const showActive =
    task.state === "queued" ||
    task.state === "planning" ||
    task.state === "researching" ||
    task.state === "executing" ||
    task.state === "waiting_for_tool" ||
    task.state === "synthesizing" ||
    task.state === "resuming";

  if (task.state === "completed" && task.segmentIndex === 0) return null;

  return (
    <div
      dir={arabic ? "rtl" : "ltr"}
      data-testid="sam-research-progress"
      className="mx-auto mb-2 flex w-full max-w-2xl flex-wrap items-center justify-between gap-2 rounded-lg border border-base-300 bg-base-200/70 px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        {showActive ? (
          <Loader2 className="size-3.5 animate-spin text-primary" />
        ) : task.state === "checkpointed" || task.state === "blocked" ? (
          <PauseCircle className="size-3.5 text-warning" />
        ) : null}
        <span className="font-medium">{stageLabel}</span>
        <span className="badge badge-ghost badge-xs">{task.state}</span>
        {task.segmentIndex > 0 ? (
          <span className="text-base-content/60">
            {arabic
              ? `المقطع ${task.segmentIndex + 1}`
              : `Segment ${task.segmentIndex + 1}`}
          </span>
        ) : null}
        {task.completedToolsCount > 0 ? (
          <span className="text-base-content/60">
            {arabic
              ? `${task.completedToolsCount} أداة مكتملة`
              : `${task.completedToolsCount} tools done`}
          </span>
        ) : null}
        {task.progressCounters.datasetRetrieved > 0 ? (
          <span className="text-base-content/60">
            {task.progressCounters.datasetTotal !== null
              ? `${task.progressCounters.datasetRetrieved}/${task.progressCounters.datasetTotal} rows`
              : `${task.progressCounters.datasetRetrieved} rows`}
          </span>
        ) : null}
        {task.researchMode === "external_website" && task.targetWebsite ? (
          <span className="badge badge-outline badge-xs" dir="ltr">
            {task.targetWebsite}
          </span>
        ) : null}
        {task.activeSkills.length > 0 ? (
          <span className="badge badge-primary badge-outline badge-xs">
            {task.activeSkills.map((s) => `${s.slug}@${s.version}`).join(", ")}
          </span>
        ) : null}
        {task.blockReason ? (
          <span className="text-warning">{task.blockReason}</span>
        ) : null}
      </div>

      <div className="flex items-center gap-1.5">
        {task.canResume && onResume ? (
          <button
            type="button"
            className="btn btn-primary btn-xs gap-1"
            onClick={onResume}
          >
            <PlayCircle className="size-3" />
            {arabic ? "متابعة" : "Resume"}
          </button>
        ) : null}
        {task.canCancel && onCancel ? (
          <button
            type="button"
            className="btn btn-ghost btn-xs gap-1 text-error"
            onClick={onCancel}
          >
            <Square className="size-3" />
            {arabic ? "إلغاء المهمة" : "Cancel"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
