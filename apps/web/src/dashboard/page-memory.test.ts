// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectCard, forgetCard, recall, recallHeight, recallOtherPeriod, remember, rememberHeight, wasOnPage } from "./page-memory.js";

const KEY = "routiq.dashboard.v1";
const OWNER = "transports-ngwa:emilienne";
const place = { screen: "phone", range: "month@all", card: "result" } as const;

beforeEach(() => localStorage.removeItem(KEY));

describe("what the first page remembers of its shape", () => {
  it("keeps a height for each screen, period and card of one person", () => {
    rememberHeight(OWNER, place, 312);
    expect(recallHeight(OWNER, place)).toBe(312);
    expect(recallHeight(OWNER, { ...place, screen: "wide" })).toBeUndefined();
    expect(recallHeight("transports-ngwa:clarisse", place)).toBeUndefined();
    expect(recallHeight(undefined, place)).toBeUndefined();
    // A period not seen yet starts from the same card in another one, on the same screen.
    expect(recallOtherPeriod(OWNER, { ...place, range: "12-months@all" })).toBe(312);
    expect(recallOtherPeriod(OWNER, { ...place, screen: "wide" })).toBeUndefined();
  });

  it("tells the default arrangement from one never read", () => {
    expect(recall(OWNER).cards).toBeUndefined();
    remember(OWNER, { cards: null });
    expect(recall(OWNER).cards).toBeNull();
  });

  it("keeps a place for a card only told about, until it is gone", () => {
    expectCard(OWNER, "my-refused", "month@all", 216);
    expect(recallHeight(OWNER, { ...place, card: "my-refused" })).toBe(216);
    rememberHeight(OWNER, { ...place, card: "my-refused" }, 250);
    expectCard(OWNER, "my-refused", "month@all", 144);
    expect(recallHeight(OWNER, { ...place, card: "my-refused" })).toBe(250);
    forgetCard(OWNER, "my-refused");
    expect(wasOnPage(OWNER, "my-refused")).toBe(false);
  });

  it("starts again from nothing when what is stored makes no sense, or storage refuses", () => {
    localStorage.setItem(KEY, "not json");
    expect(recall(OWNER)).toEqual({ heights: {} });
    localStorage.setItem(KEY, JSON.stringify({ [OWNER]: { cards: [{ card: "weather", side: "LEFT" }], offered: "all", heights: { a: "tall", b: 20 } } }));
    expect(recall(OWNER)).toEqual({ cards: [], offered: undefined, heights: { b: 20 } });
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(() => rememberHeight(OWNER, place, 300)).not.toThrow();
    full.mockRestore();
  });
});
