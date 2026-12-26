import { lazy } from "react";
import { Package } from "lucide-react";
import { canCountStock, canReadStock, canReadTransfers, STOCK_PAGE_ROLES } from "../../stock/permissions.js";
import { lazyScreen } from "../../shell/lazy-screen.js";
import type { WebModuleManifest } from "../manifest.js";
import { countSheetPapers } from "../../stock/papers.js";

/**
 * Stock (docs/specs/stock.md; contract: `MODULE_MANIFESTS` in
 * `@routiq/contracts`): the workshop's store. So far its sidebar row and the
 * Parts tab with the part picker, receipts, and issues to vehicles and work
 * orders; counts come with the next slice. Everything below goes away with the module, for every role.
 */
export const inventoryManifest: WebModuleManifest = {
  code: "INVENTORY",
  // Parts are issued to vehicles, and a receipt's invoice is a money entry.
  // Giving an item to a vehicle asks which of its work orders in progress it is for, while Maintenance is on.
  // An order starts from an item or the overview, while Purchasing is on.
  uses: ["ASSETS", "FINANCE", "MAINTENANCE", "PURCHASING"],
  navRows: [
    {
      key: "stock",
      group: "daily",
      // Right after Maintenance (stock.html), where Money also anchors; Stock
      // needs Money on, so its row is always there to stand before.
      place: { before: "finances" },
      labelKey: "stock.title",
      to: "/stock",
      icon: Package,
      // role-config: the counter and drivers have no Stock work.
      reads: (role) => STOCK_PAGE_ROLES.includes(role),
    },
  ],
  navCounts: [],
  homeCards: [],
  vehicleTabs: [],
  // Issue parts straight to the vehicle; a work order in progress offers it too.
  vehicleActions: ["issue-stock"],
  recordPanels: [],
  historyKinds: ["STOCK"],
  // role-config: a movement of parts is for those who read the store.
  historyReaders: STOCK_PAGE_ROLES,
  fields: ["workOrder.stockParts"],
  pageTabs: [],
  actions: {
    "receive-items": { form: lazyScreen(() => import("../../stock/ReceivePartsForm.js"), "ReceivePartsForm") },
    "take-items": { form: lazyScreen(() => import("../../stock/IssuePartsForm.js"), "IssuePartsForm"), needs: ["ASSETS"] },
    "send-items": {
      form: lazyScreen(() => import("../../stock/TransferFromAction.js"), "TransferFromAction"),
      // One line per item, like an order.
      width: "line-items",
    },
    "count-items": { form: lazyScreen(() => import("../../stock/CountStockForm.js"), "CountStockForm") },
  },
  importKinds: { STOCK: { icon: Package, listPath: "/stock/parts" } },
  printForms: {
    "stock-receipt": {
      records: { offered: canReadStock, list: lazyScreen(() => import("../../stock/PrintMovements.js"), "PrintReceipts") },
    },
    "stock-issue": {
      records: { offered: canReadStock, list: lazyScreen(() => import("../../stock/PrintMovements.js"), "PrintIssues") },
    },
    transfer: {
      records: { offered: canReadTransfers, list: lazyScreen(() => import("../../stock/PrintTransfers.js"), "PrintTransfers") },
    },
    "count-sheet": {
      blank: {
        offered: canCountStock,
        build: async (context, source) => (await countSheetPapers()).blankCountSheet(context, source),
      },
    },
  },
  vehicleForms: {
    "issue-stock": lazy(() => import("../../stock/VehicleIssueParts.js").then((module) => ({ default: module.VehicleIssueParts }))),
  },
};
