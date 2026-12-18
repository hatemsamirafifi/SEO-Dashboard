import { afterEach, expect, it, vi } from "vitest";

vi.mock("better-auth/react", () => ({
  createAuthClient: () => ({ useSession: vi.fn() }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("does not subscribe to hosted sessions in local_noauth", async () => {
  vi.stubEnv("AUTH_MODE", "local_noauth");
  const { authClient, useSession } = await import("./auth-client");
  expect(useSession()).toEqual({ data: null, isPending: false });
  expect(authClient.useSession).not.toHaveBeenCalled();
});

it.each(["hosted", "cloudflare_access"])(
  "keeps the session hook for %s",
  async (mode) => {
    vi.stubEnv("AUTH_MODE", mode);
    const { authClient, useSession } = await import("./auth-client");
    expect(useSession).toBe(authClient.useSession);
  },
);
