import { describe, expect, it } from "vitest";
import type { Role } from "@routiq/contracts";
import { canNamePayer, canReadOwedList, paymentMethodsFor, readsOwnBalance } from "./permissions.js";

const ROLES: Role[] = ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"];

describe("who does what with a payment (#891)", () => {
  it("shows what is owed to the people Money belongs to, and to nobody with Money off", () => {
    expect(ROLES.filter((role) => canReadOwedList(role, ["CORE", "FINANCE"]))).toEqual([
      "DIRECTOR",
      "ADMIN",
      "FINANCE",
      "CASHIER",
    ]);
    expect(ROLES.filter((role) => canReadOwedList(role, ["CORE"]))).toEqual([]);
  });

  it("gives their own balance to the technician alone, and to nobody with Money off", () => {
    expect(ROLES.filter((role) => readsOwnBalance(role, ["CORE", "FINANCE"]))).toEqual(["TECHNICIAN"]);
    expect(ROLES.filter((role) => readsOwnBalance(role, ["CORE"]))).toEqual([]);
  });

  it("lets only the office say that somebody else paid", () => {
    expect(ROLES.filter(canNamePayer)).toEqual(["DIRECTOR", "ADMIN"]);
  });

  it("keeps the bank away from the cash desk", () => {
    expect(paymentMethodsFor("CASHIER")).toEqual(["CASH", "MOMO", "OM"]);
    expect(paymentMethodsFor("FINANCE")).toContain("BANK");
  });
});
