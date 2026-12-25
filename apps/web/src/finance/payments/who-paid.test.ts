import { describe, expect, it } from "vitest";
import { cashBalance, toSettlement } from "./who-paid.js";

const SUPPLIER = { id: "44444444-4444-4444-8444-444444444444", displayName: "Garage Akwa" } as never;

describe("Who paid? (ADR-0019)", () => {
  it("is no answer until a tile is chosen", () => {
    expect(toSettlement({}, 35_000)).toBeNull();
  });

  it("takes the repair's cost as the cash given until another amount is typed", () => {
    expect(toSettlement({ answer: "CASH_DESK" }, 35_000)).toEqual({ paidBy: "CASH_DESK", cashGivenMinor: 35_000 });
    expect(toSettlement({ answer: "CASH_DESK", cashInput: "40 000" }, 35_000)).toEqual({
      paidBy: "CASH_DESK",
      cashGivenMinor: 40_000,
    });
    expect(toSettlement({ answer: "CASH_DESK", cashInput: "" }, 35_000)).toBeNull();
    expect(toSettlement({ answer: "CASH_DESK", cashInput: "0" }, 35_000)).toBeNull();
  });

  it("leaves the server to fill in the person answering, and accepts a garage not named yet", () => {
    expect(toSettlement({ answer: "PERSON" }, 35_000)).toEqual({ paidBy: "PERSON" });
    expect(toSettlement({ answer: "NOT_PAID" }, 35_000)).toEqual({ paidBy: "NOT_PAID" });
    expect(toSettlement({ answer: "NOT_PAID", supplier: SUPPLIER }, 35_000)).toEqual({
      paidBy: "NOT_PAID",
      supplierId: "44444444-4444-4444-8444-444444444444",
    });
  });

  it("sends only what the chosen tile asks", () => {
    expect(toSettlement({ answer: "PERSON", cashInput: "40000", supplier: SUPPLIER }, 35_000)).toEqual({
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
});
