import { describe, expect, it } from "vitest";
import { ROLES, type PurchaseOrderListItem, type Role } from "@routiq/contracts";
import { canCancelOrder, canDecideOrder, canOrder, canSelfApproveOrder } from "./permissions.js";

const ME = "me";
const actor = (principalId: string) => ({ principalId, displayName: principalId, scope: "WORKSPACE" as const });
const order = (sender: string, status: PurchaseOrderListItem["status"] = "WAITING_APPROVAL") => ({
  status,
  submittedBy: actor(sender),
  requester: actor(sender),
});
const allowed = (rule: (role: Role) => boolean) => ROLES.filter(rule);
const as = (role: Role) => ({ role, principalId: ME });

describe("purchase order permissions", () => {
  it("lets Direction, the Administrateur and the Technicien order", () => {
    expect(allowed((role) => canOrder(role))).toEqual(["DIRECTOR", "ADMIN", "TECHNICIAN"]);
  });

  it("lets Direction and the Administrateur decide what someone else sent", () => {
    expect(allowed((role) => canDecideOrder(as(role), order("other")))).toEqual(["DIRECTOR", "ADMIN"]);
    expect(allowed((role) => canDecideOrder(as(role), order(ME)))).toEqual([]);
    expect(canDecideOrder(as("ADMIN"), order("other", "APPROVED"))).toBe(false);
  });

  it("lets only Direction approve what they sent themselves", () => {
    expect(allowed((role) => canSelfApproveOrder(as(role), order(ME)))).toEqual(["DIRECTOR"]);
    expect(allowed((role) => canSelfApproveOrder(as(role), order("other")))).toEqual([]);
  });

  it("lets the requester cancel, and the two deciders cancel any order", () => {
    expect(allowed((role) => canCancelOrder(as(role), order(ME)))).toEqual(["DIRECTOR", "ADMIN", "TECHNICIAN"]);
    expect(allowed((role) => canCancelOrder(as(role), order("other")))).toEqual(["DIRECTOR", "ADMIN"]);
    expect(canCancelOrder(as("DIRECTOR"), order("other", "CANCELLED"))).toBe(false);
  });
});
