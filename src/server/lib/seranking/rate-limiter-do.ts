import { SeRankingError } from "./errors";
import {
  nowMonotonicMs,
  type RateLimiterCoordinator,
  type RateLimiterLease,
  type RateLimiterOptions,
} from "./rate-limit-policy";

/**
 * Cloudflare Durable Object implementation for distributed global rate limiting
 * across multiple Workers and isolates worldwide.
 */
export class SeRankingRateLimiter {
  private nextAllowedTime = 0;
  private queueCount = 0;
  private readonly maxQueue = 50;

  constructor(
    protected ctx?: unknown,
    protected env?: unknown,
  ) {}

  async acquire(options?: {
    rps?: number;
    timeoutMs?: number;
  }): Promise<{ success: boolean; waitMs: number }> {
    const rps = options?.rps && options.rps > 0 ? options.rps : 1;
    const minIntervalMs = Math.round(1000 / rps);
    const timeoutMs = options?.timeoutMs ?? 30000;

    const now = Date.now();
    const scheduledTime = Math.max(now, this.nextAllowedTime);
    const delay = scheduledTime - now;

    if (delay > 0 && this.queueCount >= this.maxQueue) {
      throw new SeRankingError(
        `Rate limit queue capacity reached (max ${this.maxQueue} concurrent requests). Try again later.`,
        429,
      );
    }

    if (delay > timeoutMs) {
      throw new SeRankingError(
        `SE Ranking request timed out in rate limit queue: wait time (${delay}ms) exceeds timeout (${timeoutMs}ms)`,
        504,
      );
    }

    this.nextAllowedTime = scheduledTime + minIntervalMs;

    if (delay > 0) {
      this.queueCount++;
      try {
        await new Promise((resolve) => setTimeout(resolve, delay));
      } finally {
        this.queueCount = Math.max(0, this.queueCount - 1);
      }
    }

    return { success: true, waitMs: delay };
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === "POST") {
      try {
        const body = (await request.json().catch(() => ({}))) as {
          rps?: number;
          timeoutMs?: number;
        };
        const result = await this.acquire(body);
        return Response.json(result);
      } catch (err: unknown) {
        if (err instanceof SeRankingError) {
          return Response.json(
            { error: err.message, statusCode: err.statusCode },
            { status: err.statusCode ?? 500 },
          );
        }
        return Response.json({ error: String(err) }, { status: 500 });
      }
    }
    return Response.json({
      queueCount: this.queueCount,
      nextAllowedTime: this.nextAllowedTime,
    });
  }
}

export class CloudflareDoRateLimiterCoordinator implements RateLimiterCoordinator {
  // oxlint-disable-next-line typescript/no-explicit-any
  constructor(private readonly namespace: any) {}

  async acquire(
    keyFingerprint: string,
    options?: RateLimiterOptions,
  ): Promise<void> {
    const id = this.namespace.idFromName(keyFingerprint);
    const stub = this.namespace.get(id);

    // Always invoke via fetch() rather than RPC: DurableObjectStub is a Proxy
    // where `typeof stub.acquire === "function"` is always true even when the
    // DO class does not extend `DurableObject` (kept dependency-free for Vitest).
    const response = await stub.fetch("https://rate-limiter/acquire", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rps: options?.rps,
        timeoutMs: options?.timeoutMs,
      }),
      signal: options?.signal,
    });

    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        statusCode?: number;
      };
      throw new SeRankingError(
        data.error ?? "Rate limiter rejected request",
        data.statusCode ?? response.status,
      );
    }
  }

  async acquireLease(
    keyFingerprint: string,
    options?: RateLimiterOptions,
  ): Promise<RateLimiterLease> {
    const start = nowMonotonicMs();
    await this.acquire(keyFingerprint, options);
    const acquiredAt = nowMonotonicMs();
    return {
      acquiredAtMonotonicMs: acquiredAt,
      waitedMs: Math.max(0, acquiredAt - start),
      release: () => {},
    };
  }
}
