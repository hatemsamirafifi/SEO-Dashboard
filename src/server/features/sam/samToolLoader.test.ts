import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyToolLoadError,
  createSamToolLoader,
  loadSamToolsModule,
  resetSamToolsModuleCacheForTests,
  SamToolLoadError,
  validateSamToolRegistry,
  type SamChatToolsModule,
} from "./samToolLoader";

function fakeModule(): SamChatToolsModule {
  return {
    buildSamMcpTools: () => ({}),
    buildSamStandaloneTools: () => ({}),
    isSamMcpBackedTool: () => false,
  };
}

async function expectLoadError(
  promise: Promise<unknown>,
): Promise<SamToolLoadError> {
  const error = await promise.then(
    () => null,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(SamToolLoadError);
  if (!(error instanceof SamToolLoadError)) {
    throw new Error("expected SamToolLoadError");
  }
  return error;
}

afterEach(() => {
  resetSamToolsModuleCacheForTests();
  vi.useRealTimers();
});

describe("samToolLoader", () => {
  it("caches a validated module after the first successful load", async () => {
    const loader = createSamToolLoader();
    const module = fakeModule();
    const importModule = vi.fn(async () => module);

    const first = await loader.load({ importModule });
    expect(first).toMatchObject({ attempts: 1, fromCache: false });
    expect(first.module).toBe(module);

    const second = await loader.load({ importModule });
    expect(second).toMatchObject({ attempts: 0, fromCache: true });
    expect(second.module).toBe(module);
    expect(importModule).toHaveBeenCalledTimes(1);
  });

  it("shares one in-flight load between concurrent callers", async () => {
    let resolveImport!: (value: unknown) => void;
    const gate = new Promise<unknown>((resolve) => {
      resolveImport = resolve;
    });
    const importModule = vi.fn(() => gate);
    const loader = createSamToolLoader();

    const first = loader.load({ importModule });
    const second = loader.load({ importModule });
    await Promise.resolve();
    expect(importModule).toHaveBeenCalledTimes(1);

    const module = fakeModule();
    resolveImport(module);
    const [a, b] = await Promise.all([first, second]);
    expect(a.module).toBe(module);
    expect(b.module).toBe(module);
    expect(a.attempts).toBe(1);
    expect(b.attempts).toBe(1);
    expect(importModule).toHaveBeenCalledTimes(1);
  });

  it("retries a transient import failure once after the retry delay", async () => {
    const loader = createSamToolLoader();
    const module = fakeModule();
    let calls = 0;
    const importModule = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("module runner RPC failed");
      return module;
    });
    const sleep = vi.fn(async () => {});

    const result = await loader.load({
      importModule,
      sleep,
      retryDelayMs: 123,
    });
    expect(result).toMatchObject({ attempts: 2, fromCache: false });
    expect(result.module).toBe(module);
    expect(importModule).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(123, undefined);
  });

  it("bounds transient retries, preserves the cause, and clears in-flight state", async () => {
    const loader = createSamToolLoader();
    const failure = new Error("fetch failed");
    const importModule = vi.fn(async () => {
      throw failure;
    });

    const error = await expectLoadError(
      loader.load({
        importModule,
        sleep: async () => {},
        maxAttempts: 99,
        retryDelayMs: 1,
      }),
    );
    expect(error.errorClass).toBe("TOOL_LOAD_TRANSIENT");
    expect(error.attempts).toBe(2);
    expect(error.cause).toBe(failure);
    expect(importModule).toHaveBeenCalledTimes(2);

    const module = fakeModule();
    const recovered = await loader.load({
      importModule: async () => module,
    });
    expect(recovered).toMatchObject({ attempts: 1, fromCache: false });
    expect(recovered.module).toBe(module);
  });

  it("times out a hung import attempt and retries once", async () => {
    vi.useFakeTimers();
    const loader = createSamToolLoader();
    const importModule = vi.fn(() => new Promise<unknown>(() => {}));

    const outcome = expectLoadError(
      loader.load({
        importModule,
        timeoutMs: 100,
        retryDelayMs: 0,
        maxAttempts: 2,
      }),
    );
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(100);
    const error = await outcome;
    expect(error.errorClass).toBe("TOOL_LOAD_TIMEOUT");
    expect(error.attempts).toBe(2);
    expect(importModule).toHaveBeenCalledTimes(2);
  });

  it("rejects an invalid tools module without retrying or caching it", async () => {
    const loader = createSamToolLoader();
    const importModule = vi.fn(async () => ({ buildSamMcpTools: () => ({}) }));

    const error = await expectLoadError(
      loader.load({ importModule, sleep: async () => {}, retryDelayMs: 1 }),
    );
    expect(error.errorClass).toBe("TOOL_LOAD_INVALID_MODULE");
    expect(error.attempts).toBe(1);
    expect(importModule).toHaveBeenCalledTimes(1);

    const module = fakeModule();
    const next = await loader.load({ importModule: async () => module });
    expect(next).toMatchObject({ attempts: 1, fromCache: false });
    expect(next.module).toBe(module);
  });

  it("does not retry permanent errors", async () => {
    const loader = createSamToolLoader();
    const importModule = vi.fn(async () => {
      throw new SyntaxError("Unexpected token");
    });

    const error = await expectLoadError(
      loader.load({ importModule, sleep: async () => {}, retryDelayMs: 1 }),
    );
    expect(error.errorClass).toBe("TOOL_LOAD_PERMANENT");
    expect(error.attempts).toBe(1);
    expect(importModule).toHaveBeenCalledTimes(1);
  });

  it("rejects pre-aborted loads without importing", async () => {
    const loader = createSamToolLoader();
    const controller = new AbortController();
    controller.abort();
    const importModule = vi.fn(async () => fakeModule());

    const error = await expectLoadError(
      loader.load({ importModule, signal: controller.signal }),
    );
    expect(error.errorClass).toBe("TOOL_LOAD_ABORTED");
    expect(error.attempts).toBe(0);
    expect(importModule).not.toHaveBeenCalled();
  });

  it("aborts an in-flight import promptly", async () => {
    const loader = createSamToolLoader();
    const controller = new AbortController();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const importModule = vi.fn(() => {
      markStarted();
      return new Promise<unknown>(() => {});
    });

    const outcome = expectLoadError(
      loader.load({
        importModule,
        signal: controller.signal,
        timeoutMs: 10_000,
      }),
    );
    await started;
    controller.abort();
    const error = await outcome;
    expect(error.errorClass).toBe("TOOL_LOAD_ABORTED");
    expect(error.attempts).toBe(1);
  });

  it("aborts during retry sleep without starting another attempt", async () => {
    const loader = createSamToolLoader();
    const controller = new AbortController();
    let markSleeping!: () => void;
    const sleeping = new Promise<void>((resolve) => {
      markSleeping = resolve;
    });
    const sleep = vi.fn((_ms: number, signal?: AbortSignal) => {
      markSleeping();
      return new Promise<void>((_resolve, reject) => {
        signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    });
    const importModule = vi.fn(async () => {
      throw new Error("module runner RPC failed");
    });

    const outcome = expectLoadError(
      loader.load({
        importModule,
        sleep,
        retryDelayMs: 250,
        maxAttempts: 2,
        signal: controller.signal,
      }),
    );
    await sleeping;
    controller.abort();
    const error = await outcome;
    expect(error.errorClass).toBe("TOOL_LOAD_ABORTED");
    expect(error.attempts).toBe(1);
    expect(importModule).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("does not cache a load that completes after reset", async () => {
    let resolveImport!: (value: unknown) => void;
    const gate = new Promise<unknown>((resolve) => {
      resolveImport = resolve;
    });
    const loader = createSamToolLoader();
    const first = loader.load({ importModule: () => gate });
    await Promise.resolve();
    loader.reset();
    const module = fakeModule();
    resolveImport(module);
    expect((await first).fromCache).toBe(false);

    const nextImport = vi.fn(async () => module);
    const next = await loader.load({ importModule: nextImport });
    expect(next).toMatchObject({ attempts: 1, fromCache: false });
    expect(nextImport).toHaveBeenCalledTimes(1);
  });

  it("caches and resets the module-level default loader", async () => {
    const module = fakeModule();
    const importModule = vi.fn(async () => module);

    const first = await loadSamToolsModule({ importModule });
    expect(first.fromCache).toBe(false);
    const second = await loadSamToolsModule();
    expect(second.fromCache).toBe(true);
    expect(second.module).toBe(module);
    expect(importModule).toHaveBeenCalledTimes(1);

    resetSamToolsModuleCacheForTests();
    const third = await loadSamToolsModule({ importModule });
    expect(third.fromCache).toBe(false);
    expect(importModule).toHaveBeenCalledTimes(2);
  });
});

describe("classifyToolLoadError", () => {
  it("maps known failure shapes to stable classes", () => {
    expect(
      classifyToolLoadError(
        new SamToolLoadError("TOOL_LOAD_PERMANENT", "broken"),
      ),
    ).toBe("TOOL_LOAD_PERMANENT");
    expect(
      classifyToolLoadError(new DOMException("aborted", "AbortError")),
    ).toBe("TOOL_LOAD_ABORTED");
    expect(
      classifyToolLoadError(new DOMException("timeout", "TimeoutError")),
    ).toBe("TOOL_LOAD_TIMEOUT");
    expect(
      classifyToolLoadError(
        new Error("does not provide an export named buildSamMcpTools"),
      ),
    ).toBe("TOOL_LOAD_INVALID_MODULE");
    expect(classifyToolLoadError(new Error("module runner RPC failed"))).toBe(
      "TOOL_LOAD_TRANSIENT",
    );
    expect(classifyToolLoadError(new SyntaxError("Unexpected token"))).toBe(
      "TOOL_LOAD_PERMANENT",
    );
  });
});

describe("validateSamToolRegistry", () => {
  it("returns the same object for a valid registry", () => {
    const valid = {
      search: {
        inputSchema: { type: "object" },
        execute: () => Promise.resolve({}),
      },
    };
    expect(validateSamToolRegistry(valid)).toBe(valid);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a primitive", "tools"],
    ["an array", []],
    ["an empty object", {}],
    ["a non-plain object", new Map()],
    ["an entry without execute", { tool: { inputSchema: {} } }],
    ["an entry without inputSchema", { tool: { execute: () => {} } }],
    [
      "an entry with an array inputSchema",
      { tool: { inputSchema: [], execute: () => {} } },
    ],
  ])("rejects %s", (_label, candidate) => {
    let thrown: unknown;
    try {
      validateSamToolRegistry(candidate);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SamToolLoadError);
    if (thrown instanceof SamToolLoadError) {
      expect(thrown.errorClass).toBe("TOOL_LOAD_INVALID_MODULE");
    }
  });
});
