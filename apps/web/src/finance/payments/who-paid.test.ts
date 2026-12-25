import { describe, expect, it } from "vitest";
import { cashBalance, leftWithYou, toSettlement } from "./who-paid.js";

const SUPPLIER = { id: "44444444-4444-4444-8444-444444444444", displayName: "Garage Akwa" } as never;

describe("Who paid? (ADR-0019)", () => {
  it("is no answer until a tile is chosen", () => {
    expect(toSettlement({})).toBeNull();
  });

  it("never fills in the cash given: the person says what they were handed", () => {
    expect(toSettlement({ answer: "CASH_DESK" })).toBeNull();
    expect(toSettlement({ answer: "CASH_DESK", cashInput: "40 000" })).toEqual({
      paidBy: "CASH_DESK",
      cashGivenMinor: 40_000,
    });
    expect(toSettlement({ answer: "CASH_DESK", cashInput: "" })).toBeNull();
    expect(toSettlement({ answer: "CASH_DESK", cashInput: "0" })).toBeNull();
  });

  it("leaves the server to fill in the person answering, and accepts a garage not named yet", () => {
    expect(toSettlement({ answer: "PERSON" })).toEqual({ paidBy: "PERSON" });
    expect(toSettlement({ answer: "NOT_PAID" })).toEqual({ paidBy: "NOT_PAID" });
    expect(toSettlement({ answer: "NOT_PAID", supplier: SUPPLIER })).toEqual({
      paidBy: "NOT_PAID",
      supplierId: "44444444-4444-4444-8444-444444444444",
    });
  });

  it("sends only what the chosen tile asks", () => {
    expect(toSettlement({ answer: "PERSON", cashInput: "40000", supplier: SUPPLIER })).toEqual({
      paidBy: "PERSON",
    });
  });

  it.each([
    ["40000", { kind: "GIVE_BACK", amountMinor: 5_000 }],
    ["30000", { kind: "OWED_TO_YOU", amountMinor: 5_000 }],
    ["35000", { kind: "EVEN" }],
    ["", null],
  ])("reads what %s given for 35 000 leaves", (cashInput, balance) => {
    expect(cashBalance({ answer: "CASH_DESK", cashInput }, 35_000)).toEqual(balance);
  });

  it("says what is left with the person answering, and nothing when it is even or somebody else's", () => {
    expect(leftWithYou({ answer: "PERSON" }, 35_000)).toEqual({ kind: "GIVE", amountMinor: 35_000 });
    expect(leftWithYou({ answer: "PERSON", personId: "p" }, 35_000)).toBeNull();
    expect(leftWithYou({ answer: "CASH_DESK", cashInput: "43000" }, 35_000)).toEqual({ kind: "TAKE_BACK", amountMinor: 8_000 });
    expect(leftWithYou({ answer: "CASH_DESK", cashInput: "30000" }, 35_000)).toEqual({ kind: "GIVE", amountMinor: 5_000 });
    expect(leftWithYou({ answer: "CASH_DESK", cashInput: "35000" }, 35_000)).toBeNull();
    expect(leftWithYou({ answer: "NOT_PAID" }, 35_000)).toBeNull();
  });
});
