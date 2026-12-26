import { randomUUID } from "node:crypto";
import { ROLES, type Role } from "@routiq/contracts";
import { describe, expect, it } from "vitest";
import "../server.js";
import { defaultApprovalRules } from "./approval-defaults.js";
import { listCommandDefinitions } from "./dispatcher.js";

/**
 * docs/reference/roles-and-access.md as data: one row per command, one column
 * per role, read off the ✓, S and A cells of its feature map. A cell here that
 * disagrees with a handler's `allowedRoles` fails, so changing who may run a
 * command means changing this table, the reference and the handler together.
 *
 * Columns: DIRECTOR, ADMIN, FINANCE, CASHIER, TECHNICIAN, DRIVER.
 */
const x = true;
const _ = false;
type Row = readonly [boolean, boolean, boolean, boolean, boolean, boolean];

const MATRIX: Readonly<Record<string, Row>> = {
  //                                      DIR ADM FIN CSH TEC DRV
  // Vehicles
  "register-asset":                      [x, x, _, _, _, _],
  "commission-asset":                    [x, x, _, _, _, _],
  "update-asset-details":                [x, x, _, _, _, _],
  "assign-asset":                        [x, x, x, _, _, _], // transfer: ADMIN submits, FINANCE/DIRECTOR approve
  "record-meter-reading":                [x, x, _, _, x, x],
  "add-note":                            [x, x, x, x, x, x],
  "acknowledge-note":                    [x, x, x, x, x, x], // Direction's notes; never their author (#98)
  "add-or-renew-document":               [x, x, x, _, _, _],
  "record-warranty":                     [x, x, x, _, _, _],
  "end-warranty":                        [x, x, x, _, _, _],
  // Maintenance
  "report-issue":                        [x, x, _, _, x, x],
  "create-work-order":                   [x, x, _, _, x, _],
  "complete-work-order":                 [x, x, _, _, x, _],
  "cancel-work-order":                   [x, x, _, _, x, _],
  "approve-work-order":                  [x, x, _, _, _, _],
  "reject-work-order":                   [x, x, _, _, _, _],
  "approve-work-order-closure":          [x, x, _, _, _, _],
  "reject-work-order-completion":        [x, x, _, _, _, _],
  "resolve-issue":                       [x, x, _, _, x, _],
  "dismiss-issue":                       [x, x, _, _, x, _],
  "change-issue-severity":               [x, x, _, _, x, x], // TEC/DRV raise only; lowering is DIR/ADM (#96)
  "take-issue":                          [x, x, _, _, x, _],
  "report-repair-not-fixed":             [x, x, _, _, _, x], // DRIVER: the vehicle they drive (#885)
  "release-asset-to-service":            [x, x, _, _, _, _],
  // Trips
  "create-activity":                     [x, x, _, _, _, x],
  "record-movement-leg":                 [x, x, _, _, _, x],
  "record-journey-sheet":                [x, x, _, _, _, x],
  "record-haulage-job-sheet":            [x, x, _, _, _, x],
  "substitute-asset":                    [x, x, _, _, _, x],
  "close-activity":                      [x, x, _, _, _, x],
  "reopen-activity":                     [x, x, _, _, _, _],
  // Planned trips (ADR-0012), Scheduling module
  "plan-trip":                           [x, x, _, _, _, _],
  "assign-trip":                         [x, x, _, _, _, _],
  "reschedule-trip":                     [x, x, _, _, _, _],
  "update-planned-trip":                 [x, x, _, _, _, _],
  "cancel-planned-trip":                 [x, x, _, _, _, _],
  "start-planned-trip":                  [x, x, _, _, _, x], // DRIVER: own trip (author, planned driver or crew driver)
  // Money
  "record-expense":                      [x, x, x, x, x, x], // TECHNICIAN: work-order lines only
  "update-pending-entry":                [x, x, x, x, x, x], // the author's own pending entry
  "record-revenue":                      [x, x, x, x, _, _],
  "attach-evidence":                     [x, x, x, x, x, x], // TECHNICIAN: work-order entries only
  "approve-entry":                       [x, _, x, _, _, _],
  "reject-entry":                        [x, _, x, _, _, _],
  "reverse-entry":                       [x, _, x, _, _, _],
  "record-payment":                      [x, _, x, x, _, _], // CASHIER: cash and mobile money only (ADR-0019)
  "reverse-payment":                     [x, _, x, _, _, _],
  "lock-period":                         [x, _, x, _, _, _],
  "reopen-period":                       [x, _, _, _, _, _],
  "register-supplier":                   [x, x, x, x, x, x], // from the list or the expense form's picker (ADR-0016)
  "update-supplier":                     [x, x, x, _, _, _],
  // People
  "register-person":                     [x, x, _, _, _, _],
  "update-person":                       [x, x, _, _, _, _],
  "add-member":                          [x, x, _, _, _, _], // ADMIN: field roles in own branches
  "update-member-role":                  [x, x, _, _, _, _],
  "deactivate-member":                   [x, x, _, _, _, _],
  "reactivate-member":                   [x, x, _, _, _, _],
  "reset-member-pin":                    [x, x, _, _, _, _],
  "change-my-pin":                       [x, x, x, x, x, x], // their own PIN only
  "arrange-my-dashboard":                [x, x, x, _, _, _], // how they arranged the Dashboard, the same readers (#883)
  "save-my-dashboard":                   [x, x, x, _, _, _], // their own dashboards, the Overview's readers (#770)
  "remove-my-dashboard":                 [x, x, x, _, _, _],
  "link-person-login":                   [x, x, _, _, _, _], // ADMIN: logins it may manage, people in its branches
  "unlink-person-login":                 [x, x, _, _, _, _],
  // Settings
  "create-branch":                       [x, _, _, _, _, _],
  "rename-branch":                       [x, _, _, _, _, _],
  "set-branch-status":                   [x, _, _, _, _, _],
  "create-category":                     [x, _, _, _, _, _],
  "relabel-category":                    [x, _, _, _, _, _],
  "deactivate-category":                 [x, _, _, _, _, _],
  "reactivate-category":                 [x, _, _, _, _, _],
  "update-approval-threshold":           [x, x, _, _, _, _], // company settings: Direction and Administrators (#711)
  "set-summary-schedule":                [x, x, _, _, _, _],
  "start-import":                        [x, x, _, _, _, _],
  "set-import-columns":                  [x, x, _, _, _, _],
  "answer-import-questions":             [x, x, _, _, _, _],
  "correct-import-rows":                 [x, x, _, _, _, _],
  "confirm-import":                      [x, x, _, _, _, _],
  "discard-import":                      [x, x, _, _, _, _],
  "update-company-details":              [x, x, _, _, _, _], // the company's name and logo (#889)
  "set-company-logo":                    [x, x, _, _, _, _],
  "remove-company-logo":                 [x, x, _, _, _, _],
  "set-company-theme":                   [x, x, _, _, _, _],
  "acknowledge-approval-rules":          [x, x, x, x, x, x], // each member their own notice (#422)
  // Stock (docs/specs/stock.md, #753)
  "create-inventory-item":               [x, x, _, _, x, _],
  "update-inventory-item":               [x, x, _, _, _, _],
  // Stock receipts (#757): the workshop receives; taking a receipt back is a correction
  "receive-stock":                       [x, x, _, _, x, _],
  "reverse-stock-receipt":               [x, x, _, _, _, _],
  // Opening stock (owner, 2026-12-15): parts on the shelf at go-live, no entry in Money
  "record-opening-stock":                [x, x, _, _, _, _],
  // Stock issues (#758): the workshop takes parts out and brings back what it did not fit
  "issue-stock":                         [x, x, _, _, x, _],
  "return-stock":                        [x, x, _, _, x, _],
  // Stock counts (#759): the Administrateur and the Technicien count; the
  // Administrateur decides, Direction only an Administrateur's count (Proposed 3)
  "count-stock":                         [_, x, _, _, x, _],
  "approve-stock-count":                 [x, x, _, _, _, _],
  "reject-stock-count":                  [x, x, _, _, _, _],
  // Purchase orders (docs/specs/stock-management.md, ADR-0017): the workshop
  // asks, a second person decides, and only a Director may approve their own
  "submit-purchase-order":               [x, x, _, _, x, _],
  "approve-purchase-order":              [x, x, _, _, _, _],
  "reject-purchase-order":               [x, x, _, _, _, _],
  "self-approve-purchase-order":         [x, _, _, _, _, _],
  "cancel-purchase-order":               [x, x, _, _, x, _],
  "receive-purchase-order":              [x, x, _, _, x, _],
  // Transfer orders: somebody at either end asks, a manager of the source
  // branch decides and settles, the workshop sends and counts
  "submit-transfer-order":               [x, x, _, _, x, _],
  "approve-transfer-order":              [x, x, _, _, _, _],
  "reject-transfer-order":               [x, x, _, _, _, _],
  "cancel-transfer-order":               [x, x, _, _, x, _],
  "dispatch-transfer":                   [x, x, _, _, x, _],
  "confirm-transfer-arrival":            [x, x, _, _, x, _],
  "settle-transfer-discrepancy":         [x, x, _, _, _, _],
  // enable-module, disable-module and set-template-preset are platform scope
  // (ADR-0005): a vendor operator runs them, no tenant role does.
};

function rolesOf(row: Row): Role[] {
  return ROLES.filter((_role, index) => row[index]);
}

describe("role × command matrix (docs/reference/roles-and-access.md)", () => {
  const workspaceCommands = listCommandDefinitions().filter((def) => def.scope !== "platform");

  it("covers every workspace command, and nothing that is not one", () => {
    const registered = [...new Set(workspaceCommands.map((def) => def.name))].sort();
    expect(registered).toEqual(Object.keys(MATRIX).sort());
  });

  for (const def of listCommandDefinitions()) {
    if (def.scope === "platform") continue;
    it(`${def.name}.v${def.version} allows exactly its row`, () => {
      const row = MATRIX[def.name];
      expect(row, `${def.name} has no row in MATRIX`).toBeDefined();
      expect([...def.allowedRoles].sort()).toEqual(rolesOf(row!).sort());
    });
  }

  it("gives every allowed role a catalog approval default, and no other role one", () => {
    const rules = defaultApprovalRules(randomUUID());
    for (const [command, row] of Object.entries(MATRIX)) {
      const withRule = [...new Set(rules.filter((r) => r.commandType === command).map((r) => r.requiredRole))].sort();
      expect(withRule, command).toEqual(rolesOf(row).sort());
    }
  });

  it("holds a work order at the same amount as an expense, and leaves Direction's own free", () => {
    const rules = defaultApprovalRules(randomUUID());
    const of = (command: string) =>
      rules
        .filter((rule) => rule.commandType === command && ["DIRECTOR", "ADMIN", "TECHNICIAN"].includes(rule.requiredRole))
        .map((rule) => `${rule.requiredRole}:${rule.amountMaxMinor ?? "*"}`)
        .sort();
    expect(of("create-work-order")).toEqual(["ADMIN:100000", "DIRECTOR:*", "DIRECTOR:100000", "TECHNICIAN:100000"]);
    expect(of("create-work-order")).toEqual(of("record-expense"));
    expect(of("complete-work-order")).toEqual(["ADMIN:*", "DIRECTOR:*", "TECHNICIAN:*"]);
  });
});
