import { Truck } from "lucide-react";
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
  vehicleActions: ["change-custodian", "transfer-branch", "commission", "record-reading"],
  recordPanels: ["readings"],
  historyKinds: ["READINGS"],
  fields: [],
  pageTabs: [],
  vehicleCard: lazyScreen(() => import("../../assets/codes/VehicleCodeCard.js"), "VehicleCodeCard"),
  // Every role reads the vehicles of its branches, and the codes are on their pages.
  printForms: { "vehicle-codes": { page: { offered: () => true, to: "/assets/codes" } } },
  actions: { reading: { form: lazyScreen(() => import("../../assets/ReadingForm.js"), "ReadingForm") } },
};
