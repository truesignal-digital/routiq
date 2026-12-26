import { describe, expect, it } from "vitest";
import { ROLES, type ModuleCode, type Role } from "@routiq/contracts";
import { canRecordReadings } from "../assets/readings.js";
import { canRecordFinance, canRecordRevenue } from "../finance/permissions.js";
import en from "../i18n/locales/en.json" with { type: "json" };
import fr from "../i18n/locales/fr.json" with { type: "json" };
import { canManageWorkOrders, canReportIssues } from "../maintenance/permissions.js";
import { APP_MODULES } from "../modules/index.js";
import { canOrder } from "../purchasing/permissions.js";
import { canAskTransfer, canCountStock, canIssueStock, canReceiveStock } from "../stock/permissions.js";
import { actionDef } from "../vehicle/actions.js";
import { ACTION_CHOICES, ACTION_GROUPS, actionChoices, isActionGroup } from "./choices.js";
import type { ActionChoiceKey, ActionGroupKey, ActionKey } from "./keys.js";

const EVERY: ModuleCode[] = ["CORE", ...APP_MODULES.map((manifest) => manifest.code)];

/** Who may send what each choice opens, asked of the check its own screen uses. */
const MAY: Record<ActionChoiceKey, (role: Role) => boolean> = {
  problem: (role) => canReportIssues(role, EVERY),
  fuel: (role) => actionDef("log-fuel").roles.includes(role),
  expense: (role) => canRecordFinance(role, EVERY),
  revenue: (role) => canRecordRevenue(role, EVERY),
  leave: (role) => actionDef("start-trip").roles.includes(role),
  arrive: (role) => actionDef("start-trip").roles.includes(role),
  trip: (role) => actionDef("start-trip").roles.includes(role),
  reading: (role) => canRecordReadings(role, EVERY),
  repair: (role) => canManageWorkOrders(role, EVERY),
  "finish-repair": (role) => canManageWorkOrders(role, EVERY),
  document: (role) => actionDef("add-document").roles.includes(role),
  "receive-items": (role) => canReceiveStock(role),
  "take-items": (role) => canIssueStock(role),
  "order-items": (role) => canOrder(role),
  "send-items": (role) => canAskTransfer(role),
  "count-items": (role) => canCountStock(role),
};

const isGroup = (key: ActionKey): key is ActionGroupKey => key in ACTION_GROUPS;
const keys = (role: Role, modules: ModuleCode[]) => actionChoices(role, modules).map((choice) => choice.key);
const without = (...codes: ModuleCode[]) => EVERY.filter((code) => !codes.includes(code));

describe("actionChoices", () => {
  it.each(ROLES)("offers %s only what the role may send, seven at most, each once", (role) => {
    const listed = ACTION_CHOICES[role];
    const held = (key: ActionKey) => (isGroup(key) ? (ACTION_GROUPS[key][role] ?? []) : [key]);
    const jobs = listed.flatMap(held);
    expect(jobs.filter((key) => !MAY[key](role))).toEqual([]);
    expect(listed.length).toBeLessThanOrEqual(7);
    for (const key of listed) expect(held(key).length, key).toBeLessThanOrEqual(7);
    expect(new Set(jobs).size).toBe(jobs.length);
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

  const grouped = (group: ActionGroupKey, role: Role, modules: ModuleCode[]) =>
    actionChoices(role, modules)
      .filter(isActionGroup)
      .filter(({ key }) => key === group)
      .flatMap(({ choices }) => choices.map((choice) => choice.key));

  it("tells a departure, an arrival and a trip already over apart, and a driver only the first two", () => {
    expect(grouped("trips", "ADMIN", EVERY)).toEqual(["leave", "arrive", "trip"]);
    expect(keys("DRIVER", EVERY)).toEqual(["problem", "leave", "arrive", "fuel", "expense", "reading"]);
    expect(keys("ADMIN", without("ACTIVITIES"))).not.toContain("trips" satisfies ActionKey);
  });

  it("holds every store job the role may do, and is gone with the store", () => {
    const store = (role: Role, modules: ModuleCode[]) => grouped("store", role, modules);
    expect(store("DIRECTOR", EVERY)).toEqual(["receive-items", "take-items", "order-items", "send-items"]);
    expect(store("ADMIN", EVERY)).toEqual(["receive-items", "take-items", "order-items", "send-items", "count-items"]);
    expect(store("TECHNICIAN", without("PURCHASING"))).toEqual(["receive-items", "send-items", "count-items"]);
    expect(keys("ADMIN", without("INVENTORY", "PURCHASING"))).not.toContain("store" satisfies ActionKey);
  });

  it("speaks to a driver about their own vehicle, and has every sentence in both languages", () => {
    const problem = actionChoices("DRIVER", EVERY).find((choice) => choice.key === "problem");
    expect(problem?.labelKey).toBe("action.driver.problem");
    const text = (catalogue: object, path: string) =>
      path.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], catalogue);
    for (const role of ROLES) {
      for (const { labelKey } of actionChoices(role, EVERY).flatMap((entry) => (isActionGroup(entry) ? [entry, ...entry.choices] : [entry]))) {
        expect(text(en, labelKey), labelKey).toEqual(expect.any(String));
        expect(text(fr, labelKey), labelKey).toEqual(expect.any(String));
      }
    }
  });
});
