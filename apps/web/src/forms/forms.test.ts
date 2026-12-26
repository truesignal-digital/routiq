import { describe, expect, it } from "vitest";
import { MODULE_CODES, ROLES, type ModuleCode, type Role } from "@routiq/contracts";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import printEn from "../i18n/locales/print.en.json";
import printFr from "../i18n/locales/print.fr.json";
import truckingEn from "../i18n/presets/trucking.en.json";
import truckingFr from "../i18n/presets/trucking.fr.json";
import "../modules/app-shell.js";
import { offeredForms } from "./forms.js";
import { PRINT_FORM_KEYS, type PrintFormKey } from "./keys.js";

const keysFor = (role: Role, modules: readonly ModuleCode[] = MODULE_CODES) => offeredForms(role, modules).map(({ key }) => key);
const partsOf = (role: Role, key: PrintFormKey) => {
  const form = offeredForms(role, MODULE_CODES).find((offered) => offered.key === key);
  return [form?.blank && "blank", form?.records && "records"].filter(Boolean);
};

describe("the forms each role may print (#942)", () => {
  const expected: Record<Role, readonly PrintFormKey[]> = {
    // An Administrateur or the workshop counts the store; Direction approves the count.
    DIRECTOR: PRINT_FORM_KEYS.filter((key) => key !== "count-sheet"),
    ADMIN: PRINT_FORM_KEYS,
    FINANCE: ["trip-sheet", "work-order", "stock-receipt", "stock-issue", "money-voucher", "payment", "vehicle-codes"],
    CASHIER: ["money-voucher", "payment", "vehicle-codes"],
    TECHNICIAN: ["problem-report", "work-order", "purchase-order", "delivery", "stock-receipt", "stock-issue", "transfer", "count-sheet", "vehicle-codes"],
    DRIVER: ["trip-sheet", "problem-report", "money-voucher", "vehicle-codes"],
  };
  it.each(ROLES)("%s", (role) => {
    expect(keysFor(role)).toEqual(expected[role]);
  });

  it("prints a trip sheet blank for who records trips, and from the trips for who reads them", () => {
    expect(partsOf("DRIVER", "problem-report")).toEqual(["blank"]);
    expect(partsOf("DRIVER", "trip-sheet")).toEqual(["blank", "records"]);
    expect(partsOf("FINANCE", "trip-sheet")).toEqual(["records"]);
  });

  it("offers nothing of a module that is off, and nothing at all with every one off", () => {
    expect(keysFor("DIRECTOR", ["CORE", "ASSETS", "ACTIVITIES"])).toEqual(["trip-sheet", "vehicle-codes"]);
    for (const role of ROLES) expect(keysFor(role, ["CORE"]), role).toEqual([]);
    expect(offeredForms(undefined, MODULE_CODES)).toEqual([]);
  });
});

it("calls a form what the printed paper calls itself", () => {
  const titled: Partial<Record<PrintFormKey, keyof typeof printEn.titles>> = {
    "problem-report": "problemReport",
    "work-order": "workOrder",
    "purchase-order": "purchaseOrder",
    "stock-receipt": "stockReceipt",
    "stock-issue": "stockIssue",
    transfer: "transferOrder",
    "count-sheet": "countSheet",
    payment: "payment",
  };
  for (const [key, title] of Object.entries(titled) as [PrintFormKey, keyof typeof printEn.titles][]) {
    expect(en.forms.items[key].name).toBe(printEn.titles[title]);
    expect(fr.forms.items[key].name).toBe(printFr.titles[title]);
  }
  for (const words of [en, fr, truckingEn, truckingFr]) {
    expect(words.forms.items["trip-sheet"].name).toBe(words.activities.sheetTitle);
  }
  for (const words of [en, fr, truckingEn, truckingFr]) {
    expect(words.forms.items["vehicle-codes"].name).toBe(words.assets.codes.title);
  }
});
