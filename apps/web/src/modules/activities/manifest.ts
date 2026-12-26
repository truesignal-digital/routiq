import { Route, UserRound } from "lucide-react";
import type { Role } from "@routiq/contracts";
import { lazyScreen } from "../../shell/lazy-screen.js";
import type { WebModuleManifest } from "../manifest.js";

const onlyFor =
  (roles: readonly Role[]) =>
  (role: Role): boolean =>
    roles.includes(role);

/**
 * Trips: trips, their sheets and the people who drive
 * (contract: `MODULE_MANIFESTS` in `@routiq/contracts`).
 */
export const activitiesManifest: WebModuleManifest = {
  code: "ACTIVITIES",
  // A trip runs vehicles and shows the money recorded on it.
  uses: ["ASSETS", "FINANCE"],
  navRows: [
    {
      key: "activities",
      group: "daily",
      place: { after: "assets" },
      labelKey: "activities.title",
      to: "/activities",
      icon: Route,
      // role-config: the counter and the workshop have no trips to run (ADR-0009).
      reads: onlyFor(["DIRECTOR", "ADMIN", "FINANCE", "DRIVER"]),
    },
    {
      key: "persons",
      group: "company",
      place: { before: "users" },
      labelKey: "persons.title",
      to: "/more/persons",
      icon: UserRound,
      reads: onlyFor(["DIRECTOR", "ADMIN", "FINANCE"]),
    },
  ],
  navCounts: [],
  homeCards: [],
  vehicleTabs: ["trips"],
  vehicleActions: ["start-trip"],
  recordPanels: ["trip"],
  historyKinds: ["TRIPS"],
  fields: ["entry.tripLink", "vehicle.lastTrip"],
  pageTabs: [],
  actions: {
    leave: { form: lazyScreen(() => import("../../activities/LeaveForm.js"), "LeaveForm"), needs: ["ASSETS"] },
    arrive: { form: lazyScreen(() => import("../../activities/ArriveForm.js"), "ArriveForm"), needs: ["ASSETS"] },
    // A whole trip is a long form, so it keeps its page.
    trip: { to: "/activities/record", needs: ["ASSETS"] },
  },
  importKinds: { PEOPLE: { icon: UserRound, listPath: "/more/persons" } },
};
