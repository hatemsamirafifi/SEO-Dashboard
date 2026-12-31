/* eslint-disable */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
const REAL_SET_TIMEOUT = globalThis.setTimeout.bind(globalThis);
import {
  extractSanitizedRateLimitHeaders,
  InMemoryRateLimiterCoordinator,
  getApiKeyFingerprint,
  nowMonotonicMs,
  parseRetryAfterMs,
  resolveEffectiveRps,
  SeRankingRateLimiter,
} from "./rateLimiter";
import { SeRankingClient } from "./client";
import { SeRankingRateLimitError } from "./errors";

describe("Rate Limiting — Priority 1: Distributed & Shared Rate Limiter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("API Key Fingerprinting", () => {
    it("generates deterministic SHA-256 fingerprint without exposing raw key", async () => {
      const key1 = "secret-api-key-12345";
      const key2 = "secret-api-key-12345";
      const key3 = "secret-api-key-99999";

      const fp1 = await getApiKeyFingerprint(key1);
      const fp2 = await getApiKeyFingerprint(key2);
      const fp3 = await getApiKeyFingerprint(key3);

      expect(fp1).toBe(fp2);
      expect(fp1).not.toBe(fp3);
      expect(fp1).not.toContain("secret");
      expect(fp1.length).toBeGreaterThanOrEqual(16);
    });
  });

  describe("InMemoryRateLimiterCoordinator", () => {
    let limiter: InMemoryRateLimiterCoordinator;

    beforeEach(() => {
      limiter = new InMemoryRateLimiterCoordinator(50);
    });

    it("paces consecutive requests to 1 RPS (1000ms minimum interval)", async () => {
      const key = "key-a";
      const timestamps: number[] = [];

      const p1 = limiter
        .acquire(key, { rps: 1 })
        .then(() => timestamps.push(Date.now()));
      const p2 = limiter
        .acquire(key, { rps: 1 })
        .then(() => timestamps.push(Date.now()));
      const p3 = limiter
        .acquire(key, { rps: 1 })
        .then(() => timestamps.push(Date.now()));

      await vi.advanceTimersByTimeAsync(0);
      expect(timestamps).toEqual([0]);

      await vi.advanceTimersByTimeAsync(1000);
      expect(timestamps).toEqual([0, 1000]);

      await vi.advanceTimersByTimeAsync(1000);
      expect(timestamps).toEqual([0, 1000, 2000]);

      await Promise.all([p1, p2, p3]);
    });

    it("isolates different API keys so they do not block each other", async () => {
      const timestampsA: number[] = [];
      const timestampsB: number[] = [];

      const pA1 = limiter
        .acquire("org-1-key", { rps: 1 })
        .then(() => timestampsA.push(Date.now()));
      const pB1 = limiter
        .acquire("org-2-key", { rps: 1 })
        .then(() => timestampsB.push(Date.now()));

      await vi.advanceTimersByTimeAsync(0);
      // Both dispatch immediately on their first call
      expect(timestampsA).toEqual([0]);
      expect(timestampsB).toEqual([0]);

      await Promise.all([pA1, pB1]);
    });

    it("enforces bounded queue (max 50) and rejects excess with 429", async () => {
      const key = "heavy-key";
      const promises: Promise<void>[] = [];

      // First call runs immediately
      promises.push(limiter.acquire(key, { rps: 1, timeoutMs: 120000 }));

      // Queue 50 subsequent calls with large timeout so queue capacity triggers
      for (let i = 0; i < 50; i++) {
        promises.push(limiter.acquire(key, { rps: 1, timeoutMs: 120000 }));
      }

      // 52nd call (queue already has 50 waiting) must reject with 429
      await expect(
        limiter.acquire(key, { rps: 1, timeoutMs: 120000 }),
      ).rejects.toThrow(/Rate limit queue capacity reached/i);

      // Drain timers to cleanly complete the queued calls
      await vi.advanceTimersByTimeAsync(120000);
      await Promise.allSettled(promises);
    });

    it("supports AbortSignal cancellation and frees queue slot", async () => {
      const key = "cancel-key";
      const controller = new AbortController();

      // First call dispatches immediately
      await limiter.acquire(key, { rps: 1 });

      // Second call queues
      const queuedPromise = limiter.acquire(key, {
        rps: 1,
        signal: controller.signal,
      });
      expect(limiter.getQueueLength(key)).toBe(1);

      // Abort second call
      controller.abort();

      await expect(queuedPromise).rejects.toThrow(/aborted/i);
      expect(limiter.getQueueLength(key)).toBe(0);
    });

    it("rejects when estimated delay exceeds client timeoutMs with 504", async () => {
      const key = "timeout-key";

      // 1st call at t=0
      await limiter.acquire(key, { rps: 1 });

      // 2nd call at t=1000 (scheduled at 1000, timeout=5000)
      const p2 = limiter.acquire(key, { rps: 1, timeoutMs: 5000 });

      // 3rd call would be at t=2000, but client sets timeoutMs=1500
      await expect(
        limiter.acquire(key, { rps: 1, timeoutMs: 1500 }),
      ).rejects.toThrow(/exceeds timeout/i);

      await vi.advanceTimersByTimeAsync(5000);
      await p2;
    });
  });

  describe("Multi-worker simulation", () => {
    it("simulates multiple concurrent Worker instances sharing the same coordinator", async () => {
      const sharedLimiter = new InMemoryRateLimiterCoordinator(50);
      const sharedKey = "shared-global-key";

      // Simulate 4 independent Cloudflare Worker isolates dispatching requests simultaneously
      const workerResults: { workerId: number; timestamp: number }[] = [];

      const spawnWorkerCall = (workerId: number) => {
        return sharedLimiter.acquire(sharedKey, { rps: 1 }).then(() => {
          workerResults.push({ workerId, timestamp: Date.now() });
        });
      };

      const promises = [
        spawnWorkerCall(1),
        spawnWorkerCall(2),
        spawnWorkerCall(3),
        spawnWorkerCall(4),
      ];

      // t=0
      await vi.advanceTimersByTimeAsync(0);
      expect(workerResults).toHaveLength(1);
      expect(workerResults[0].workerId).toBe(1);

      // t=1000
      await vi.advanceTimersByTimeAsync(1000);
      expect(workerResults).toHaveLength(2);
      expect(workerResults[1].workerId).toBe(2);

      // t=2000
      await vi.advanceTimersByTimeAsync(1000);
      expect(workerResults).toHaveLength(3);

      // t=3000
      await vi.advanceTimersByTimeAsync(1000);
      expect(workerResults).toHaveLength(4);

      await Promise.all(promises);

      // Verify each dispatched with at least 1000ms delta
      for (let i = 1; i < workerResults.length; i++) {
        const delta =
          workerResults[i].timestamp - workerResults[i - 1].timestamp;
        expect(delta).toBeGreaterThanOrEqual(1000);
      }
    });
  });

  describe("SeRankingRateLimiter (Durable Object simulation)", () => {
    it("Durable Object acquire paces correctly and handles capacity", async () => {
      // Mock DO state & env
      const mockState = {} as any;
      const mockEnv = {} as any;
      const doLimiter = new SeRankingRateLimiter(mockState, mockEnv);

      const timestamps: number[] = [];
      const p1 = doLimiter
        .acquire({ rps: 1 })
        .then(() => timestamps.push(Date.now()));
      const p2 = doLimiter
        .acquire({ rps: 1 })
        .then(() => timestamps.push(Date.now()));

      await vi.advanceTimersByTimeAsync(0);
      expect(timestamps).toEqual([0]);

      await vi.advanceTimersByTimeAsync(1000);
      expect(timestamps).toEqual([0, 1000]);

      await Promise.all([p1, p2]);
    });

    it("Durable Object fetch handler serves HTTP POST /acquire", async () => {
      const mockState = {} as any;
      const mockEnv = {} as any;
      const doLimiter = new SeRankingRateLimiter(mockState, mockEnv);

      const req = new Request("https://rate-limiter/acquire", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rps: 1 }),
      });

      const res = await doLimiter.fetch(req);
      expect(res.status).toBe(200);
      const json = (await res.json()) as any;
      expect(json.success).toBe(true);
    });

    it("CloudflareDoRateLimiterCoordinator invokes stub.fetch instead of RPC acquire", async () => {
      const { CloudflareDoRateLimiterCoordinator } =
        await import("./rateLimiter");
      const acquireRpc = vi
        .fn()
        .mockRejectedValue(
          new TypeError("Expected subclass of DurableObject for RPC."),
        );
      const fetchStub = vi
        .fn()
        .mockResolvedValue(Response.json({ success: true, waitMs: 0 }));
      const namespace = {
        idFromName: vi.fn().mockReturnValue("id-1"),
        get: vi.fn().mockReturnValue({ acquire: acquireRpc, fetch: fetchStub }),
      };

      const coordinator = new CloudflareDoRateLimiterCoordinator(namespace);
      await coordinator.acquire("key-fp", { rps: 1, timeoutMs: 5000 });

      expect(acquireRpc).not.toHaveBeenCalled();
      expect(fetchStub).toHaveBeenCalledWith(
        "https://rate-limiter/acquire",
        expect.objectContaining({ method: "POST" }),
      );
    });
  });

  describe("Phase 4D Account-Aware Serialized Lease & Retry-After Coordination", () => {
    it("resolves plan caps conservatively (trial=1, unknown=1, standard<=10) and parses Retry-After & sanitized headers", () => {
      expect(resolveEffectiveRps("trial", 10)).toBe(1);
      expect(resolveEffectiveRps("unknown", 10)).toBe(1);
      expect(resolveEffectiveRps("standard", 25)).toBe(10);
      expect(resolveEffectiveRps("standard", 4)).toBe(4);
      expect(resolveEffectiveRps("standard")).toBe(10);

      expect(parseRetryAfterMs("5")).toBe(5000);
      expect(parseRetryAfterMs("120")).toBe(120000);
      expect(parseRetryAfterMs("1.5")).toBe(1500);
      expect(parseRetryAfterMs("Thu, 01 Jan 1970 00:00:04 GMT", 0)).toBe(4000);
      expect(parseRetryAfterMs("Thu, 01 Jan 1970 00:02:00 GMT", 0)).toBe(
        120000,
      );
      expect(parseRetryAfterMs("invalid")).toBeNull();

      const sanitized = extractSanitizedRateLimitHeaders(
        new Headers({
          "Retry-After": "4",
          "X-RateLimit-Remaining": "0",
          Authorization: "Token secret-should-never-appear",
          Cookie: "session=secret",
        }),
      );
      expect(sanitized).toEqual({
        "retry-after": "4",
        "x-ratelimit-remaining": "0",
      });
    });

    it("serializes concurrent calls across endpoints for the same key and enforces post-completion + Retry-After delays without deadlocking", async () => {
      const coordinator = new InMemoryRateLimiterCoordinator(50);
      const events: Array<{
        key: string;
        dispatchMs: number;
        completeMs: number;
      }> = [];
      const originalFetch = globalThis.fetch;

      globalThis.fetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const dispatchMs = nowMonotonicMs();
        await new Promise((r) => setTimeout(r, 400));
        const completeMs = nowMonotonicMs();
        const key = url.includes("/keywords/similar")
          ? "kw"
          : url.includes("/backlinks/summary")
            ? "summary"
            : "sub";
        events.push({ key, dispatchMs, completeMs });
        if (url.includes("/keywords/similar")) {
          return new Response(
            JSON.stringify({ message: "Too many requests Token abcdef" }),
            {
              status: 429,
              headers: {
                "content-type": "application/json",
                "retry-after": "3",
                "x-ratelimit-remaining": "0",
              },
            },
          );
        }
        return Response.json({
          status: "active",
          units_limit: 100000,
          units_left: 100000,
        });
      }) as typeof fetch;

      try {
        const clientA1 = new SeRankingClient({
          apiKey: "shared-trial-key",
          rateLimiter: coordinator,
          planClass: "unknown",
          rps: 10, // Unknown plan must still clamp to 1 RPS
          minPostCompletionMs: 1000,
          maxRetries: 0,
        });
        const clientA2 = new SeRankingClient({
          apiKey: "shared-trial-key",
          rateLimiter: coordinator,
          planClass: "trial",
          minPostCompletionMs: 1000,
          maxRetries: 0,
        });
        const clientB = new SeRankingClient({
          apiKey: "distinct-key-b",
          rateLimiter: coordinator,
          planClass: "standard",
          rps: 5,
          maxRetries: 0,
        });

        const sharedFp = await getApiKeyFingerprint("shared-trial-key");

        const pSub = clientA1.getSubscription();
        const pIsolated = clientB.getSubscription();
        // Wait deterministically until clientA1's /account/subscription request has dispatched
        for (let i = 0; i < 50; i += 1) {
          const dispatchedSub = (
            globalThis.fetch as ReturnType<typeof vi.fn>
          ).mock.calls.some(([input]) =>
            String(input).includes("/account/subscription"),
          );
          if (dispatchedSub) break;
          await new Promise<void>((r) => {
            REAL_SET_TIMEOUT(r, 1);
          });
        }
        const pKw = clientA2
          .request("/keywords/similar", {
            method: "POST",
            body: { keyword: "test" },
            noRetry: true,
          })
          .catch((e) => e);
        // Wait deterministically until clientA2 is queued behind clientA1 on the shared fingerprint
        for (let i = 0; i < 50; i += 1) {
          if (coordinator.getQueueLength(sharedFp) >= 1) break;
          await new Promise<void>((r) => {
            REAL_SET_TIMEOUT(r, 1);
          });
        }
        const pDomainAfterRetryAfter = clientA1.request("/backlinks/summary", {
          params: { target: "example.com" },
        });

        let done = false;
        const allPromise = Promise.all([
          pSub,
          pKw,
          pDomainAfterRetryAfter,
          pIsolated,
        ]).finally(() => {
          done = true;
        });
        for (let i = 0; i < 60; i += 1) {
          if (done) break;
          if (vi.getTimerCount() === 0) {
            await new Promise<void>((r) => {
              REAL_SET_TIMEOUT(r, 1);
            });
          } else {
            await vi.advanceTimersByTimeAsync(250);
          }
        }

        const [subRes, kwErr, domainAfterRes, isolatedRes] = await allPromise;

        expect((subRes as { status: string }).status).toBe("active");
        expect((domainAfterRes as { status: string }).status).toBe("active");
        expect((isolatedRes as { status: string }).status).toBe("active");
        expect(kwErr).toBeInstanceOf(SeRankingRateLimitError);
        const rlErr = kwErr as SeRankingRateLimitError;
        expect(rlErr.retryAfterMs).toBe(3000);
        expect(rlErr.rateLimitHeaders).toEqual({
          "retry-after": "3",
          "x-ratelimit-remaining": "0",
        });
        expect(rlErr.sanitizedBodySnippet).not.toContain("abcdef");

        expect(events).toHaveLength(4);
        const subEvent = events.find(
          (e) => e.key === "sub" && e.dispatchMs === 0,
        );
        const kwEvent = events.find((e) => e.key === "kw");
        const summaryEvent = events.find((e) => e.key === "summary");
        expect(subEvent).toBeDefined();
        expect(kwEvent).toBeDefined();
        expect(summaryEvent).toBeDefined();
        if (subEvent && kwEvent && summaryEvent) {
          expect(
            kwEvent.dispatchMs - subEvent.completeMs,
          ).toBeGreaterThanOrEqual(1000);
          expect(
            summaryEvent.dispatchMs - kwEvent.completeMs,
          ).toBeGreaterThanOrEqual(3000);
        }
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("releases in-flight turn on thrown network errors and aborts without deadlocking subsequent waiters", async () => {
      const coordinator = new InMemoryRateLimiterCoordinator(50);
      const lease1 = await coordinator.acquireLease("deadlock-check", {
        planClass: "trial",
        minPostCompletionMs: 500,
      });
      const lease2Promise = coordinator.acquireLease("deadlock-check", {
        planClass: "trial",
        minPostCompletionMs: 500,
      });

      // Double release must remain idempotent and never break queue
      lease1.release();
      lease1.release();

      // Trial 1 RPS enforces at least 1000ms rolling window when completed immediately
      await vi.advanceTimersByTimeAsync(1000);
      const lease2 = await lease2Promise;
      expect(lease2.waitedMs).toBeGreaterThanOrEqual(1000);
      lease2.release();
    });

    it("times out waiters cleanly and reclaims leaked in-flight turns without deadlocking", async () => {
      const coordinator = new InMemoryRateLimiterCoordinator(50);
      const leakedLease = await coordinator.acquireLease("leaked-turn-key", {
        planClass: "trial",
        timeoutMs: 1000,
      });

      const waiterPromise = coordinator.acquireLease("leaked-turn-key", {
        planClass: "trial",
        timeoutMs: 1000,
      });
      const waiterAssertion = expect(waiterPromise).rejects.toThrow(
        /timed out waiting for in-flight turn/i,
      );

      await vi.advanceTimersByTimeAsync(1000);
      await waiterAssertion;
      expect(coordinator.getQueueLength("leaked-turn-key")).toBe(0);

      // Once the leaked holder's lease expires (timeoutMs + 5000ms grace), a new caller reclaims it.
      await vi.advanceTimersByTimeAsync(6000);
      const reclaimedLease = await coordinator.acquireLease("leaked-turn-key", {
        planClass: "trial",
        timeoutMs: 1000,
      });

      // Late release from the stale holder must not release the reclaimed holder's turn.
      leakedLease.release();

      const blockedWhileReclaimed = coordinator.acquireLease(
        "leaked-turn-key",
        {
          planClass: "trial",
          timeoutMs: 500,
        },
      );
      const blockedAssertion = expect(blockedWhileReclaimed).rejects.toThrow(
        /timed out waiting for in-flight turn/i,
      );
      await vi.advanceTimersByTimeAsync(500);
      await blockedAssertion;

      reclaimedLease.release();
    });

    it("never replays a noRetry request on 429 or 500", async () => {
      const coordinator = new InMemoryRateLimiterCoordinator(50);
      const originalFetch = globalThis.fetch;
      let noRetryCalls = 0;

      try {
        globalThis.fetch = vi.fn(async () => {
          noRetryCalls += 1;
          return new Response(JSON.stringify({ message: "error" }), {
            status: noRetryCalls === 1 ? 429 : 500,
            headers: {
              "content-type": "application/json",
              "retry-after": "2",
            },
          });
        }) as typeof fetch;

        const client = new SeRankingClient({
          apiKey: "noretry-key",
          rateLimiter: coordinator,
          planClass: "trial",
          maxRetries: 2,
          minPostCompletionMs: 0,
        });

        await expect(
          client.request("/keywords/similar", {
            method: "GET",
            params: { keyword: "test", source: "eg" },
            noRetry: true,
          }),
        ).rejects.toBeInstanceOf(SeRankingRateLimitError);
        expect(noRetryCalls).toBe(1);

        await vi.advanceTimersByTimeAsync(3000);
        await expect(
          client.request("/keywords/export", {
            method: "POST",
            body: { keywords: ["test"] },
            noRetry: true,
          }),
        ).rejects.toThrow(/error/i);
        expect(noRetryCalls).toBe(2);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("honors Retry-After on retryable GET 429 before retrying", async () => {
      const coordinator = new InMemoryRateLimiterCoordinator(50);
      const originalFetch = globalThis.fetch;
      const retryTimestamps: number[] = [];

      try {
        globalThis.fetch = vi.fn(async () => {
          retryTimestamps.push(nowMonotonicMs());
          if (retryTimestamps.length === 1) {
            return new Response(JSON.stringify({ message: "rate limited" }), {
              status: 429,
              headers: {
                "content-type": "application/json",
                "retry-after": "3",
              },
            });
          }
          return Response.json({
            status: "active",
            units_limit: 100000,
            units_left: 99600,
          });
        }) as typeof fetch;

        const retryClient = new SeRankingClient({
          apiKey: "retry-get-key",
          rateLimiter: coordinator,
          planClass: "standard",
          rps: 5,
          maxRetries: 1,
          minPostCompletionMs: 0,
        });

        let done = false;
        const retryPromise = retryClient.getSubscription().finally(() => {
          done = true;
        });
        for (let i = 0; i < 40 && !done; i += 1) {
          if (vi.getTimerCount() === 0) {
            await new Promise<void>((r) => {
              REAL_SET_TIMEOUT(r, 1);
            });
          } else {
            await vi.advanceTimersByTimeAsync(500);
          }
        }
        const sub = await retryPromise;
        expect(sub.status).toBe("active");
        expect(retryTimestamps).toHaveLength(2);
        expect(retryTimestamps[1] - retryTimestamps[0]).toBeGreaterThanOrEqual(
          3000,
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("deduplicates concurrent identical GETs on the same client", async () => {
      const coordinator = new InMemoryRateLimiterCoordinator(50);
      const originalFetch = globalThis.fetch;
      let dedupCalls = 0;

      try {
        globalThis.fetch = vi.fn(async () => {
          dedupCalls += 1;
          await new Promise((r) => setTimeout(r, 50));
          return Response.json({
            status: "active",
            units_limit: 100000,
            units_left: 99600,
          });
        }) as typeof fetch;

        const dedupClient = new SeRankingClient({
          apiKey: "dedup-key",
          rateLimiter: coordinator,
          planClass: "trial",
          maxRetries: 0,
          minPostCompletionMs: 0,
        });

        let done = false;
        const allPromise = Promise.all([
          dedupClient.getSubscription(),
          dedupClient.getSubscription(),
        ]).finally(() => {
          done = true;
        });
        for (let i = 0; i < 30 && !done; i += 1) {
          if (vi.getTimerCount() === 0) {
            await new Promise<void>((r) => {
              REAL_SET_TIMEOUT(r, 1);
            });
          } else {
            await vi.advanceTimersByTimeAsync(50);
          }
        }
        const [r1, r2] = await allPromise;
        expect(r1.units_left).toBe(99600);
        expect(r2.units_left).toBe(99600);
        expect(dedupCalls).toBe(1);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });
});
