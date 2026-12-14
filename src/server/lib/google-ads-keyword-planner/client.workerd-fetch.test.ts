import { afterEach, describe, expect, it, vi } from "vitest";
import { KeywordPlannerClient } from "./client";

function makeCustomerResponse() {
  return new Response(
    JSON.stringify({
      results: [
        {
          customer: {
            id: "1234567890",
            descriptiveName: "Test Planner Account",
            currencyCode: "USD",
            timeZone: "UTC",
            testAccount: true,
            manager: false,
          },
        },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("KeywordPlannerClient workerd WebIDL fetch binding", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("never passes class instance as `this` to injected fetchFn", async () => {
    const innerSpy = vi.fn<typeof fetch>(async () => makeCustomerResponse());
    function strictWorkerdFetch(
      this: unknown,
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError(
          "Illegal invocation: function called with incorrect `this` reference.",
        );
      }
      return innerSpy(input, init);
    }

    const client = new KeywordPlannerClient({
      fetchFn: strictWorkerdFetch as typeof fetch,
    });
    const row = await client.verifyCustomerAccount({
      customerId: "1234567890",
      loginCustomerId: "1234567890",
      accessToken: "test-access-token",
    });

    expect(innerSpy).toHaveBeenCalledTimes(1);
    expect(row.id).toBe("1234567890");
    expect(row.currencyCode).toBe("USD");
  });

  it("invokes globalThis.fetch safely when no fetchFn option is passed", async () => {
    const innerSpy = vi.fn<typeof fetch>(async () => makeCustomerResponse());
    function strictGlobalFetch(
      this: unknown,
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError(
          "Illegal invocation: function called with incorrect `this` reference.",
        );
      }
      return innerSpy(input, init);
    }
    globalThis.fetch = strictGlobalFetch as typeof fetch;

    const client = new KeywordPlannerClient();
    const row = await client.verifyCustomerAccount({
      customerId: "1234567890",
      loginCustomerId: null,
      accessToken: "test-access-token",
    });

    expect(innerSpy).toHaveBeenCalledTimes(1);
    expect(row.id).toBe("1234567890");
  });
});
