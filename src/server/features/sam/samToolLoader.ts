// Deterministic, single-flight, bounded loader for SAM's lazy MCP tool graph.
import type { Tool, ToolSet } from "ai";
import type * as SamChatToolsNamespace from "./samChatTools";
export type SamChatToolsModule = typeof SamChatToolsNamespace;
export type SamToolLoadErrorClass =
  | "TOOL_LOAD_ABORTED"
  | "TOOL_LOAD_TIMEOUT"
  | "TOOL_LOAD_TRANSIENT"
  | "TOOL_LOAD_INVALID_MODULE"
  | "TOOL_LOAD_PERMANENT";
export class SamToolLoadError extends Error {
  constructor(
    readonly errorClass: SamToolLoadErrorClass,
    message: string,
    readonly attempts = 0,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "SamToolLoadError";
  }
}
export type SamToolLoadOptions = {
  importModule?: () => Promise<unknown>;
  signal?: AbortSignal;
  timeoutMs?: number;
  retryDelayMs?: number;
  maxAttempts?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};
export type SamToolLoadResult = {
  module: SamChatToolsModule;
  durationMs: number;
  attempts: number;
  fromCache: boolean;
};
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_DELAY_MS = 250;
const MAX_ATTEMPTS = 2;
const INVALID_MODULE_PATTERN =
  /invalid module|missing export|does not provide an export|no matching export/;
const TRANSIENT_PATTERN =
  /rpc|fetch|network|transport|econnreset|econnrefused|module[-_\s]?runner|socket|connection reset|service unavailable|status 50[23]/;
const PERMANENT_PATTERN =
  /unexpected token|cannot find module|module not found|err_module_not_found|permission|eacces|eperm|forbidden|not a function|(?:syntax|type|reference)error/;
function loadAborted(attempts: number, cause?: unknown): SamToolLoadError {
  return new SamToolLoadError("TOOL_LOAD_ABORTED", "aborted", attempts, cause);
}
function invalidModule(message: string): SamToolLoadError {
  return new SamToolLoadError("TOOL_LOAD_INVALID_MODULE", message);
}
function errorText(error: unknown): string {
  if (typeof error !== "object" || error === null) return String(error);
  const name =
    "name" in error && typeof error.name === "string" ? error.name : "";
  const message =
    "message" in error && typeof error.message === "string"
      ? error.message
      : "";
  const code =
    "code" in error &&
    (typeof error.code === "string" || typeof error.code === "number")
      ? String(error.code)
      : "";
  return `${name} ${message} ${code}`.trim();
}
export function classifyToolLoadError(error: unknown): SamToolLoadErrorClass {
  if (error instanceof SamToolLoadError) return error.errorClass;
  const lowered = errorText(error).toLowerCase();
  const isTimeout = /timeout|timed\s*out|time\s+limit/.test(lowered);
  if (/abort(?:ed|error)/.test(lowered) && !isTimeout)
    return "TOOL_LOAD_ABORTED";
  if (isTimeout) return "TOOL_LOAD_TIMEOUT";
  if (INVALID_MODULE_PATTERN.test(lowered)) return "TOOL_LOAD_INVALID_MODULE";
  if (TRANSIENT_PATTERN.test(lowered)) return "TOOL_LOAD_TRANSIENT";
  if (PERMANENT_PATTERN.test(lowered)) return "TOOL_LOAD_PERMANENT";
  return "TOOL_LOAD_TRANSIENT";
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isToolEntry(entry: unknown): entry is Tool {
  if (!isRecord(entry)) return false;
  return isRecord(entry.inputSchema) && typeof entry.execute === "function";
}
function isToolSet(tools: unknown): tools is ToolSet {
  if (!isRecord(tools)) return false;
  const proto: unknown = Object.getPrototypeOf(tools);
  const entries = Object.values(tools);
  const validProto = proto === Object.prototype || proto === null;
  return validProto && entries.length > 0 && entries.every(isToolEntry);
}
export function validateSamToolRegistry(tools: unknown): ToolSet {
  if (!isToolSet(tools)) throw invalidModule("SAM tool registry is invalid");
  return tools;
}
function isSamChatToolsModule(raw: unknown): raw is SamChatToolsModule {
  if (!isRecord(raw)) return false;
  return (
    typeof raw.buildSamMcpTools === "function" &&
    typeof raw.isSamMcpBackedTool === "function"
  );
}
function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function timeoutError(): SamToolLoadError {
  return new SamToolLoadError("TOOL_LOAD_TIMEOUT", "timed out");
}
function importWithTimeout(
  importModule: () => Promise<unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<unknown> {
  if (signal?.aborted) return Promise.reject(loadAborted(0));
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(loadAborted(0));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  let rejectTimeout!: (error: SamToolLoadError) => void;
  const timedOut = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });
  const timer = setTimeout(() => rejectTimeout(timeoutError()), timeoutMs);
  const imported = Promise.resolve().then(importModule);
  return Promise.race([imported, timedOut, aborted]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  });
}
function waitForRetry(
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
  ms: number,
  signal: AbortSignal | undefined,
  attempts: number,
): Promise<void> {
  if (signal?.aborted) return Promise.reject(loadAborted(attempts));
  if (ms <= 0) return Promise.resolve();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(loadAborted(attempts));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([sleep(ms, signal), aborted])
    .catch((error: unknown) => {
      const errorClass = classifyToolLoadError(error);
      throw new SamToolLoadError(
        errorClass === "TOOL_LOAD_ABORTED"
          ? "TOOL_LOAD_ABORTED"
          : "TOOL_LOAD_TRANSIENT",
        "retry wait failed",
        attempts,
        error,
      );
    })
    .finally(() => signal?.removeEventListener("abort", onAbort));
}
export function createSamToolLoader() {
  let cached: SamChatToolsModule | null = null;
  let inFlight: Promise<SamToolLoadResult> | null = null;
  let epoch = 0;
  const runLoad = async (
    options: SamToolLoadOptions | undefined,
    startedEpoch: number,
  ): Promise<SamToolLoadResult> => {
    const importModule =
      options?.importModule ?? (() => import("./samChatTools"));
    const signal = options?.signal;
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const retryDelayMs = options?.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    const sleep = options?.sleep ?? defaultSleep;
    const requested = options?.maxAttempts;
    const maxAttempts =
      requested !== undefined && Number.isFinite(requested)
        ? Math.min(MAX_ATTEMPTS, Math.max(1, Math.trunc(requested)))
        : MAX_ATTEMPTS;
    const startedAt = Date.now();
    for (let attempts = 1; attempts <= maxAttempts; attempts += 1) {
      if (signal?.aborted) throw loadAborted(attempts - 1);
      try {
        const raw = await importWithTimeout(importModule, timeoutMs, signal);
        if (signal?.aborted) throw loadAborted(attempts);
        if (!isSamChatToolsModule(raw)) throw invalidModule("bad tools module");
        if (startedEpoch === epoch) cached = raw;
        const durationMs = Date.now() - startedAt;
        return { module: raw, durationMs, attempts, fromCache: false };
      } catch (error) {
        const errorClass = classifyToolLoadError(error);
        if (errorClass === "TOOL_LOAD_ABORTED")
          throw loadAborted(attempts, error);
        const retryable =
          errorClass === "TOOL_LOAD_TRANSIENT" ||
          errorClass === "TOOL_LOAD_TIMEOUT";
        if (!retryable || attempts >= maxAttempts) {
          throw new SamToolLoadError(errorClass, "failed", attempts, error);
        }
        await waitForRetry(sleep, retryDelayMs, signal, attempts);
      }
    }
    throw new SamToolLoadError("TOOL_LOAD_TRANSIENT", "exhausted", maxAttempts);
  };
  return {
    async load(options?: SamToolLoadOptions): Promise<SamToolLoadResult> {
      const signal = options?.signal;
      if (signal?.aborted) throw loadAborted(0);
      if (cached)
        return { module: cached, durationMs: 0, attempts: 0, fromCache: true };
      const run = (inFlight ??= runLoad(options, epoch));
      try {
        const result = await run;
        if (signal?.aborted) throw loadAborted(result.attempts);
        return result;
      } finally {
        if (inFlight === run) inFlight = null;
      }
    },
    reset() {
      epoch += 1;
      cached = null;
      inFlight = null;
    },
  };
}
const defaultLoader = createSamToolLoader();
export function loadSamToolsModule(
  options?: SamToolLoadOptions,
): Promise<SamToolLoadResult> {
  return defaultLoader.load(options);
}
export function resetSamToolsModuleCacheForTests(): void {
  defaultLoader.reset();
}
