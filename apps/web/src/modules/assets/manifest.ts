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
  vehicleActions: ["change-custodian", "transfer-branch", "commission", "record-reading"],
  recordPanels: ["readings"],
  historyKinds: ["READINGS"],
  fields: [],
  pageTabs: [],
  vehicleCard: lazyScreen(() => import("../../assets/codes/VehicleCodeCard.js"), "VehicleCodeCard"),
  actions: { reading: { form: lazyScreen(() => import("../../assets/ReadingForm.js"), "ReadingForm") } },
  importKinds: {
    VEHICLES: { icon: Truck, listPath: "/assets/list", recordPath: (id) => `/assets/${id}` },
    READINGS: { icon: Gauge, listPath: "/assets/list" },
  },
};
