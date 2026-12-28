// Stream-chunk and budget helpers extracted from samGenerationModel.ts
// to keep both modules strictly under the repository max-lines budget.

import type { LanguageModelMiddleware } from "ai";
import type { SamGenerationStage } from "./samGenerationPolicy";

type StreamHook = NonNullable<LanguageModelMiddleware["wrapStream"]>;
type StreamResult = Awaited<ReturnType<StreamHook>>;
export type SamStreamPart =
  StreamResult["stream"] extends ReadableStream<infer T> ? T : never;
export type SamStreamFinish = Extract<SamStreamPart, { type: "finish" }>;

export function isBudgetRejectedError(error: unknown): boolean {
  if (
    !error ||
    typeof error !== "object" ||
    !("statusCode" in error) ||
    (error.statusCode !== 400 && error.statusCode !== 422)
  ) {
    return false;
  }
  const detail = [
    "message" in error && typeof error.message === "string"
      ? error.message
      : "",
    "responseBody" in error && typeof error.responseBody === "string"
      ? error.responseBody
      : "",
  ].join(" ");
  return /max[_ -]?(?:completion[_ -]?)?(?:output[_ -]?)?tokens|(?:output|completion).{0,30}(?:token limit|budget)/i.test(
    detail,
  );
}

export function createProviderChunkStream(
  chunks: AsyncGenerator<SamStreamPart, void>,
  abort: AbortController,
): ReadableStream<SamStreamPart> {
  let cancelled = false;
  return new ReadableStream<SamStreamPart>({
    async pull(controller) {
      try {
        const item = await chunks.next();
        if (cancelled) return;
        if (item.done) controller.close();
        else controller.enqueue(item.value);
      } catch (error) {
        if (cancelled) return;
        controller.enqueue({ type: "error", error });
        controller.close();
      }
    },
    async cancel() {
      cancelled = true;
      abort.abort();
      await chunks.return();
    },
  });
}

export async function* readStreamParts(
  stream: ReadableStream<SamStreamPart>,
): AsyncGenerator<SamStreamPart, void> {
  const reader = stream.getReader();
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) return;
      yield item.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export type SamChunkState = {
  retry: boolean;
  toolsStarted: boolean;
  errored: boolean;
};

export function isSamToolEvent(type: SamStreamPart["type"]): boolean {
  return (
    type === "tool-input-start" ||
    type === "tool-call" ||
    type === "tool-result" ||
    type === "tool-approval-request"
  );
}

export function shouldSkipFinalToolNoise(
  stage: SamGenerationStage,
  type: SamStreamPart["type"],
): boolean {
  if (stage !== "recover" && stage !== "synthesize") return false;
  return (
    isSamToolEvent(type) ||
    type === "tool-input-delta" ||
    type === "tool-input-end"
  );
}

export function canRecoverLengthFinish(input: {
  finishReason: string;
  aborted: boolean;
  visibleText: boolean;
  state: SamChunkState;
  recoveryAttempts: number;
  maxRecoveryAttempts: number;
  remainingOutput: number;
}): boolean {
  return (
    input.finishReason === "length" &&
    !input.aborted &&
    !input.visibleText &&
    !input.state.toolsStarted &&
    !input.state.errored &&
    input.recoveryAttempts < input.maxRecoveryAttempts &&
    input.remainingOutput >= 256
  );
}
