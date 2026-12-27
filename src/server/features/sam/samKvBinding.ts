// Runtime-safe Cloudflare KV binding resolution for SAM-3 persistence.
//
// In Cloudflare Workers / Miniflare the `cloudflare:workers` virtual module
// exposes the bound namespace via `env.KV`. In Node/Vitest unit tests that
// virtual import throws, so resolution gracefully falls back to `undefined`
// and callers use their in-memory test stores.

export interface SamKvNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isSamKvNamespace(value: unknown): value is SamKvNamespace {
  if (!isRecord(value)) return false;
  return (
    typeof value.get === "function" &&
    typeof value.put === "function" &&
    typeof value.delete === "function"
  );
}

export async function resolveSamKvEnv(explicitEnv?: {
  KV?: unknown;
}): Promise<{ KV?: SamKvNamespace } | undefined> {
  const explicitKv = explicitEnv?.KV;
  if (isSamKvNamespace(explicitKv)) {
    return { KV: explicitKv };
  }

  try {
    const mod: unknown = await import("cloudflare:workers");
    if (!isRecord(mod)) return undefined;
    const env = mod.env;
    if (!isRecord(env)) return undefined;
    const kv = env.KV;
    return isSamKvNamespace(kv) ? { KV: kv } : undefined;
  } catch {
    return undefined;
  }
}
