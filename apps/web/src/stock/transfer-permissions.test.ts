import { describe, expect, it } from "vitest";
import { ROLES, type Role } from "@routiq/contracts";
import { transferInTransit, transferOrder } from "../test/transfer-order.js";
import {
  canAskTransfer,
  canCancelTransfer,
  canConfirmTransfer,
  canDecideTransfer,
  canDispatchTransfer,
  canSettleTransfer,
} from "./permissions.js";

const waiting = transferOrder();
const approved = transferOrder({ status: "APPROVED" });
const moving = transferInTransit();
const SOURCE = [waiting.source.branch.id];
const DESTINATION = [waiting.destination.branch.id];
const allowed = (rule: (role: Role) => boolean) => ROLES.filter(rule);
const as = (role: Role, branchScope: "ALL" | readonly string[] = "ALL", principalId = "someone-else") => ({
  role,
  branchScope,
  principalId,
});
const MANAGERS = ["DIRECTOR", "ADMIN"];
const MOVERS = ["DIRECTOR", "ADMIN", "TECHNICIAN"];

describe("transfer order permissions", () => {
  it("lets Direction, the Administrateur and the Technicien ask", () => {
    expect(allowed(canAskTransfer)).toEqual(MOVERS);
  });

  it("lets a manager of the source branch decide, never the requester", () => {
    expect(allowed((role) => canDecideTransfer(as(role, SOURCE), waiting))).toEqual(MANAGERS);
    expect(allowed((role) => canDecideTransfer(as(role, DESTINATION), waiting))).toEqual([]);
    expect(allowed((role) => canDecideTransfer(as(role, "ALL", waiting.requester.principalId!), waiting))).toEqual([]);
    expect(canDecideTransfer(as("ADMIN"), approved)).toBe(false);
  });

  it("lets the requester or a source manager cancel until the dispatch", () => {
    expect(allowed((role) => canCancelTransfer(as(role, SOURCE), approved))).toEqual(MANAGERS);
    expect(
      allowed((role) => canCancelTransfer(as(role, DESTINATION, waiting.requester.principalId!), waiting)),
    ).toEqual(MOVERS);
    expect(canCancelTransfer(as("DIRECTOR"), moving)).toBe(false);
  });

  it("lets the source branch dispatch once approved", () => {
    expect(allowed((role) => canDispatchTransfer(as(role, SOURCE), approved))).toEqual(MOVERS);
    expect(canDispatchTransfer(as("TECHNICIAN", DESTINATION), approved)).toBe(false);
    expect(canDispatchTransfer(as("TECHNICIAN", SOURCE), waiting)).toBe(false);
  });

  it("lets the destination confirm, never the dispatcher", () => {
    expect(allowed((role) => canConfirmTransfer(as(role, DESTINATION), moving))).toEqual(MOVERS);
    expect(canConfirmTransfer(as("TECHNICIAN", SOURCE), moving)).toBe(false);
    expect(canConfirmTransfer(as("DIRECTOR", "ALL", moving.dispatch!.by.principalId!), moving)).toBe(false);
  });

  it("lets a source manager who took no part settle", () => {
    const confirmer = { principalId: "awa", displayName: "Awa", scope: "WORKSPACE" as const };
    const partly = transferInTransit({
      confirmations: [{ id: "c1", by: confirmer, at: "2026-12-22T09:00:00.000Z", economicDate: "2026-12-22", lines: [] }],
    });
    expect(allowed((role) => canSettleTransfer(as(role, SOURCE), partly))).toEqual(MANAGERS);
    expect(canSettleTransfer(as("ADMIN", DESTINATION), partly)).toBe(false);
    expect(canSettleTransfer(as("ADMIN", "ALL", "awa"), partly)).toBe(false);
    expect(canSettleTransfer(as("ADMIN", "ALL", moving.dispatch!.by.principalId!), partly)).toBe(false);
  });
});
