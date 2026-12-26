import { describe, expect, it } from "vitest";
import { ROLES } from "../roles.js";
import {
  COMING_UP_CODES,
  COMING_UP_READER_ROLES,
  comingUpQuery,
  comingUpResponse,
  comingUpWaitsOn,
  TODO_CODES,
  todoQuery,
  TODO_READER_ROLES,
  todoResponse,
  todoWaitsOn,
} from "./fleet-attention.js";

const id = "8b7f3a52-2c1e-4c55-9a0e-6f1d2b3c4d5e";
const scope = { ambientBranch: "IGNORED", branchIds: "ALL" } as const;

describe("fleet To do and Coming up", () => {
  it("gate each read on exactly the roles some row waits on", () => {
    expect([...TODO_READER_ROLES].sort()).toEqual(
      ROLES.filter((role) => TODO_CODES.some((code) => todoWaitsOn(code, role))).sort(),
    );
    expect([...COMING_UP_READER_ROLES].sort()).toEqual(
      ROLES.filter((role) => COMING_UP_CODES.some((code) => comingUpWaitsOn(code, role))).sort(),
    );
    expect(TODO_READER_ROLES).not.toContain("DRIVER");
  });

  it("send approvals to the approvers and problems to the workshop, like the navigation counts", () => {
    expect(ROLES.filter((role) => todoWaitsOn("ENTRIES_AWAITING_APPROVAL", role))).toEqual(["DIRECTOR", "FINANCE"]);
    expect(ROLES.filter((role) => todoWaitsOn("ISSUE_UNPLANNED", role))).toEqual(["DIRECTOR", "ADMIN", "TECHNICIAN"]);
    expect(ROLES.filter((role) => todoWaitsOn("PERIOD_OPEN", role))).toEqual(["DIRECTOR", "FINANCE"]);
  });

  it("send fuel per km only to the roles that read vehicle money (#668)", () => {
    expect(ROLES.filter((role) => todoWaitsOn("FUEL_PER_KM_HIGH", role))).toEqual(["DIRECTOR", "ADMIN", "FINANCE"]);
    const row = {
      code: "FUEL_PER_KM_HIGH",
      severity: "WARNING",
      link: { kind: "asset", id, number: "VH007" },
      asset: { id, assetCode: "VH007" },
      branchId: id,
      since: "2026-10-01T00:00:00.000Z",
      params: { amountMinor: 360, currency: "XAF", medianMinor: 290, percentAbove: 24 },
    };
    const parsed = todoResponse.parse({ businessDate: "2026-10-10", scope, rows: [row], totalCount: 1 });
    expect(parsed.rows[0]?.params).toEqual(row.params);
    const zero = { ...row, params: { ...row.params, percentAbove: 0 } };
    expect(todoResponse.safeParse({ businessDate: "2026-10-10", scope, rows: [zero], totalCount: 1 }).success).toBe(false);
  });

  it("send work already agreed to the workshop and the store, and missing units to who settles them", () => {
    for (const code of [
      "REPAIRS_TO_FINISH",
      "DELIVERIES_TO_RECEIVE",
      "TRANSFERS_TO_RECEIVE",
      "TRANSFERS_TO_SEND",
      "ORDERS_TO_CORRECT",
    ] as const) {
      expect(ROLES.filter((role) => todoWaitsOn(code, role)), code).toEqual(["ADMIN", "TECHNICIAN"]);
    }
    // A count is made again by rejecting it, so it goes to who decides counts.
    for (const code of ["TRANSFERS_TO_SETTLE", "COUNTS_TO_REDO"] as const) {
      expect(ROLES.filter((role) => todoWaitsOn(code, role)), code).toEqual(["DIRECTOR", "ADMIN"]);
    }
    // A refused entry opens its page only for a role that may read it; the technician's opens the repair.
    expect(ROLES.filter((role) => todoWaitsOn("COSTS_REFUSED", role))).toEqual(["TECHNICIAN"]);
    expect(ROLES.filter((role) => todoWaitsOn("ENTRIES_REFUSED", role))).toEqual(["ADMIN", "FINANCE"]);
  });

  it("ask for every row, or for the repairs", () => {
    expect(todoQuery.parse({})).toEqual({ oneRowPerVehicle: false });
    expect(todoQuery.parse({ oneRowPerVehicle: "true", about: "repairs" })).toEqual({ oneRowPerVehicle: true, about: "repairs" });
    expect(todoQuery.safeParse({ about: "money" }).success).toBe(false);
  });

  it("say the Ambient Branch was ignored, and nothing else", () => {
    const body = { businessDate: "2026-10-10", scope, rows: [], totalCount: 0 };
    expect(todoResponse.parse(body)).toEqual(body);
    expect(todoResponse.safeParse({ ...body, scope: { ...scope, ambientBranch: "APPLIED" } }).success).toBe(false);
  });

  it("link a record by kind and id, and a list by kind alone", () => {
    const row = {
      code: "DOCUMENT_EXPIRED",
      severity: "CRITICAL",
      asset: { id, assetCode: "VH005" },
      branchId: id,
      since: "2026-10-01T00:00:00.000Z",
      params: { daysLeft: -3, expiresAt: "2026-10-07" },
    };
    const parse = (link: unknown) =>
      todoResponse.safeParse({ businessDate: "2026-10-10", scope, rows: [{ ...row, link }], totalCount: 1 }).success;
    expect(parse({ kind: "document", id, number: "VT-1" })).toBe(true);
    expect(parse({ kind: "approvals", id: null, number: null })).toBe(true);
    expect(parse({ kind: "document", id: null, number: null })).toBe(false);
    expect(parse({ kind: "approvals", id, number: null })).toBe(false);
  });

  it("carry codes, never sentences", () => {
    const body = {
      businessDate: "2026-10-10",
      scope,
      rows: [
        {
          code: "ENTRIES_AWAITING_APPROVAL",
          severity: "WARNING",
          link: { kind: "approvals", id: null, number: null },
          asset: null,
          branchId: null,
          since: "2026-10-07T08:00:00.000Z",
          params: { count: 6, amountMinor: 1_140_000, currency: "XAF", days: 3, sentence: "6 expenses wait" },
        },
      ],
      totalCount: 1,
    };
    const parsed = todoResponse.parse(body);
    expect(parsed.rows[0]?.params).not.toHaveProperty("sentence");
    expect(todoResponse.safeParse({ ...body, rows: [{ ...body.rows[0], code: "SIX_EXPENSES" }] }).success).toBe(false);
  });

  it("look 14 or 30 days ahead, 14 when unsaid", () => {
    expect(comingUpQuery.parse({})).toEqual({ days: 14 });
    expect(comingUpQuery.parse({ days: "30" })).toEqual({ days: 30 });
    expect(comingUpQuery.safeParse({ days: "7" }).success).toBe(false);
  });

  it("name what Coming up could not count", () => {
    const body = { businessDate: "2026-10-10", windowDays: 14, scope, rows: [], totalCount: 0, notCounted: ["SERVICE_DUE_BY_KM"] };
    expect(comingUpResponse.parse(body)).toEqual(body);
  });
});
