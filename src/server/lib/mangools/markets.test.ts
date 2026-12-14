import { describe, expect, it } from "vitest";
import { resolveMangoolsMarket, resolveMangoolsPlatformId } from "./markets";
import { MangoolsUnsupportedMarketError } from "./errors";

describe("Mangools Markets & Platform Resolution", () => {
  it("resolves Egypt (2818) with Arabic language correctly", () => {
    const market = resolveMangoolsMarket(2818, "ar");
    expect(market.locationId).toBe(2818);
    expect(market.languageId).toBe(1019);
    expect(market.countryCode).toBe("EG");
  });

  it("resolves Egypt with numeric language id 1019", () => {
    const market = resolveMangoolsMarket(2818, "1019");
    expect(market.locationId).toBe(2818);
    expect(market.languageId).toBe(1019);
  });

  it("resolves Saudi Arabia (2682) with Arabic language correctly", () => {
    const market = resolveMangoolsMarket(2682, "ar");
    expect(market.locationId).toBe(2682);
    expect(market.languageId).toBe(1019);
    expect(market.countryCode).toBe("SA");
  });

  it("throws MangoolsUnsupportedMarketError for non-MENA markets", () => {
    expect(() => resolveMangoolsMarket(2840, "en")).toThrow(
      MangoolsUnsupportedMarketError,
    );
  });

  it("throws MangoolsUnsupportedMarketError for non-Arabic language in Egypt", () => {
    expect(() => resolveMangoolsMarket(2818, "en")).toThrow(
      MangoolsUnsupportedMarketError,
    );
  });

  it("maps desktop platform to 1 and mobile platform to 2", () => {
    expect(resolveMangoolsPlatformId("desktop")).toBe(1);
    expect(resolveMangoolsPlatformId("mobile")).toBe(2);
  });
});
