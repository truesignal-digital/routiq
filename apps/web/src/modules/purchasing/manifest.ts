import { canReadPurchaseOrders } from "../../stock/permissions.js";
import { lazyScreen } from "../../shell/lazy-screen.js";
import type { WebModuleManifest } from "../manifest.js";

/**
 * Purchasing: purchase orders a second person approves (ADR-0017; contract:
 * `MODULE_MANIFESTS` in `@routiq/contracts`). It adds the Purchase orders tab
 * to the Stock page.
 */
export const purchasingManifest: WebModuleManifest = {
  code: "PURCHASING",
  // Its tab sits on the Stock page; its orders name items and suppliers.
  uses: ["INVENTORY"],
  navRows: [],
  navCounts: [],
  homeCards: [],
  vehicleTabs: [],
  vehicleActions: [],
  recordPanels: [],
  historyKinds: [],
  fields: [],
  pageTabs: ["stock.orders"],
  actions: {
    "order-items": {
      form: lazyScreen(() => import("../../purchasing/PurchaseOrderForm.js"), "PurchaseOrderForm"),
      // One line per item, each with its quantity and price.
      width: "line-items",
    },
  },
  printForms: {
    "purchase-order": {
      records: {
        offered: canReadPurchaseOrders,
        list: lazyScreen(() => import("../../purchasing/PrintOrders.js"), "PrintPurchaseOrders"),
      },
    },
    delivery: {
      records: {
        offered: canReadPurchaseOrders,
        list: lazyScreen(() => import("../../purchasing/PrintOrders.js"), "PrintDeliveries"),
      },
    },
  },
};
