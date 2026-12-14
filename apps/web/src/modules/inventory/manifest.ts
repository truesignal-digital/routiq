import { Package } from "lucide-react";
import { STOCK_PAGE_ROLES } from "../../stock/permissions.js";
import type { WebModuleManifest } from "../manifest.js";

/**
 * Stock (docs/specs/stock.md; contract: `MODULE_MANIFESTS` in
 * `@routiq/contracts`): the workshop's store. So far its sidebar row and the
 * Parts tab with the part picker; receipts, issues and counts come with the
 * next slices. Everything below goes away with the module, for every role.
 */
export const inventoryManifest: WebModuleManifest = {
  code: "INVENTORY",
  // Parts are issued to vehicles, and a receipt's invoice is a money entry.
  uses: ["ASSETS", "FINANCE"],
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
  vehicleActions: [],
  recordPanels: [],
  historyKinds: [],
  fields: [],
  pageTabs: [],
};
