import { describe, expect, it } from "vitest";
import { ROLES, type ModuleCode, type Role } from "@routiq/contracts";
import { canRecordReadings } from "../assets/readings.js";
import { canRecordFinance, canRecordRevenue } from "../finance/permissions.js";
import en from "../i18n/locales/en.json" with { type: "json" };
import fr from "../i18n/locales/fr.json" with { type: "json" };
import { canManageWorkOrders, canReportIssues } from "../maintenance/permissions.js";
import { APP_MODULES } from "../modules/index.js";
import { canOrder } from "../purchasing/permissions.js";
import { canIssueStock, canReceiveStock } from "../stock/permissions.js";
import { actionDef } from "../vehicle/actions.js";
import { ACTION_CHOICES, actionChoices } from "./choices.js";
import type { ActionChoiceKey } from "./keys.js";

const EVERY: ModuleCode[] = ["CORE", ...APP_MODULES.map((manifest) => manifest.code)];

/** Who may send what each choice opens, asked of the check its own screen uses. */
const MAY: Record<ActionChoiceKey, (role: Role) => boolean> = {
  problem: (role) => canReportIssues(role, EVERY),
  fuel: (role) => actionDef("log-fuel").roles.includes(role),
  expense: (role) => canRecordFinance(role, EVERY),
  revenue: (role) => canRecordRevenue(role, EVERY),
  trip: (role) => actionDef("start-trip").roles.includes(role),
  reading: (role) => canRecordReadings(role, EVERY),
  repair: (role) => canManageWorkOrders(role, EVERY),
  "finish-repair": (role) => canManageWorkOrders(role, EVERY),
  document: (role) => actionDef("add-document").roles.includes(role),
  "receive-items": (role) => canReceiveStock(role),
  "take-items": (role) => canIssueStock(role),
  "order-items": (role) => canOrder(role),
};

const keys = (role: Role, modules: ModuleCode[]) => actionChoices(role, modules).map((choice) => choice.key);
const without = (...codes: ModuleCode[]) => EVERY.filter((code) => !codes.includes(code));

describe("actionChoices", () => {
  it.each(ROLES)("offers %s only what the role may send, seven at most, each once", (role) => {
    const listed = ACTION_CHOICES[role];
    expect(listed.filter((key) => !MAY[key](role))).toEqual([]);
    expect(listed.length).toBeLessThanOrEqual(7);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("offers nothing while the member is loading", () => {
    expect(actionChoices(undefined, undefined)).toEqual([]);
  });

  it("drops a choice whose module is off, or that needs one that is", () => {
    expect(keys("CASHIER", EVERY)).toEqual(["expense", "fuel", "revenue"]);
    expect(keys("CASHIER", without("FINANCE"))).toEqual([]);
    // Fuel asks which vehicle; an expense does not have to.
    expect(keys("CASHIER", without("ASSETS"))).toEqual(["expense", "revenue"]);
    expect(keys("DRIVER", without("ACTIVITIES"))).toEqual(["problem", "fuel", "expense", "reading"]);
  });

  it("speaks to a driver about their own vehicle, and has every sentence in both languages", () => {
    expect(actionChoices("DRIVER", EVERY).find((choice) => choice.key === "problem")?.labelKey).toBe("action.driver.problem");
    const text = (catalogue: object, path: string) =>
      path.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], catalogue);
    for (const role of ROLES) {
      for (const { labelKey } of actionChoices(role, EVERY)) {
        expect(text(en, labelKey), labelKey).toEqual(expect.any(String));
        expect(text(fr, labelKey), labelKey).toEqual(expect.any(String));
      }
    }
  });
});
