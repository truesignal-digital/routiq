import { lazy } from "react";
import { Gauge, Truck } from "lucide-react";
import { lazyScreen } from "../../shell/lazy-screen.js";
import type { WebModuleManifest } from "../manifest.js";

/**
 * Assets: the fleet list and every vehicle's own page (contract:
 * `MODULE_MANIFESTS` in `@routiq/contracts`). Off, the Trucks row and the
 * pages under /assets go, with the vehicle actions that change the vehicle.
 * Odometer readings are the vehicle's own facts (#755): they stay with Trips off.
 */
export const assetsManifest: WebModuleManifest = {
  code: "ASSETS",
  uses: ["FINANCE"],
  navRows: [
    { key: "assets", group: "daily", place: { after: "home" }, labelKey: "assets.title", to: "/assets", icon: Truck },
  ],
  navCounts: [],
  homeCards: ["assets"],
  vehicleTabs: [],
  vehicleActions: ["change-custodian", "transfer-branch", "commission", "record-reading", "add-warranty"],
  recordPanels: ["readings", "warranty"],
  historyKinds: ["READINGS"],
  fields: [],
  pageTabs: [],
  // Every role reads the vehicles of its branches, and the codes are on their pages.
  printForms: { "vehicle-codes": { page: { offered: () => true, to: "/assets/codes" } } },
  recordViews: {
    warranty: lazyScreen(() => import("../../assets/warranties/WarrantyRecord.js"), "WarrantyRecord"),
  },
  vehicleForms: {
    "add-warranty": lazy(() =>
      import("../../assets/warranties/VehicleAddWarranty.js").then((module) => ({ default: module.VehicleAddWarranty })),
    ),
  },
  vehicleCard: lazyScreen(() => import("../../assets/VehicleCards.js"), "VehicleCards"),
  actions: { reading: { form: lazyScreen(() => import("../../assets/ReadingForm.js"), "ReadingForm") } },
  importKinds: {
    VEHICLES: { icon: Truck, listPath: "/assets/list", recordPath: (id) => `/assets/${id}` },
    READINGS: { icon: Gauge, listPath: "/assets/list" },
  },
};
