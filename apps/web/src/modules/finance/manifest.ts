import { Banknote, Fuel } from "lucide-react";
import { moneyReadScope } from "@routiq/contracts";
import { canReadFinanceEntries } from "../../finance/permissions.js";
import { canReadOwedList } from "../../finance/payments/permissions.js";
import { lazyScreen } from "../../shell/lazy-screen.js";
import type { WebModuleManifest } from "../manifest.js";

/**
 * Money: entries, their approval, accounting months and every total or cost
 * built from them (contract: `MODULE_MANIFESTS` in `@routiq/contracts`).
 */
export const financeManifest: WebModuleManifest = {
  code: "FINANCE",
  // Entries are charged to vehicles; logging fuel records the odometer reading with it.
  // The driver's first page lists the problems they reported.
  uses: ["ASSETS", "ACTIVITIES", "MAINTENANCE"],
  navRows: [
    {
      key: "finances",
      group: "daily",
      place: { after: "maintenance" },
      labelKey: "finance.entries.title",
      // The Money page opens on its Overview; a role without one lands on Entries.
      to: "/finance",
      match: "/finance",
      icon: Banknote,
      // A driver reads only the entries they recorded, on their truck and trips.
      reads: (role, enabledModules) =>
        canReadFinanceEntries(role, enabledModules) && moneyReadScope(role) !== "OWN_ENTRIES",
      // The count opens the To approve tab (#664), across every branch it covers.
      count: {
        key: "moneyWaiting",
        labelKey: "shell.counts.moneyWaiting",
        to: "/finance/approve",
        search: { branch: "all" },
      },
    },
  ],
  navCounts: [{ key: "moneyWaiting", listKey: (slug) => ["ws", slug, "finance", "approvals"] }],
  homeCards: ["overview"],
  vehicleTabs: ["money"],
  vehicleActions: ["log-fuel", "record-expense", "attach-evidence", "record-revenue", "review-entry", "reverse-entry"],
  recordPanels: ["entry"],
  historyKinds: ["MONEY"],
  fields: ["trip.money"],
  pageTabs: [],
  importKinds: {
    EXPENSES: { icon: Banknote, listPath: "/finance/entries" },
    FUEL: { icon: Fuel, listPath: "/finance/entries" },
  },
  actions: {
    fuel: { form: lazyScreen(() => import("../../vehicle/forms/LogFuelForm.js"), "LogFuelForm"), needs: ["ASSETS"] },
    expense: { form: lazyScreen(() => import("../../finance/RecordFromAction.js"), "RecordExpenseFromAction") },
    revenue: { form: lazyScreen(() => import("../../finance/RecordFromAction.js"), "RecordRevenueFromAction") },
  },
  printForms: {
    "money-voucher": {
      records: {
        offered: canReadFinanceEntries,
        list: lazyScreen(() => import("../../finance/PrintVouchers.js"), "PrintVouchers"),
      },
    },
    payment: {
      records: {
        offered: canReadOwedList,
        list: lazyScreen(() => import("../../finance/payments/PrintPayments.js"), "PrintPayments"),
      },
    },
  },
};
