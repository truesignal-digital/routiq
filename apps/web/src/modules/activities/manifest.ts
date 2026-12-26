import { Route, UserRound } from "lucide-react";
import type { Role } from "@routiq/contracts";
import { canRecordActivities } from "../../activities/permissions.js";
import { lazyScreen } from "../../shell/lazy-screen.js";
import type { WebModuleManifest } from "../manifest.js";
import { tripPapers } from "../../activities/papers.js";

const onlyFor =
  (roles: readonly Role[]) =>
  (role: Role): boolean =>
    roles.includes(role);

// role-config: the counter and the workshop have no trips to run (ADR-0009).
const readsTrips = onlyFor(["DIRECTOR", "ADMIN", "FINANCE", "DRIVER"]);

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
      reads: readsTrips,
    },
  ],
  navCounts: [],
  homeCards: [],
  vehicleTabs: ["trips"],
  vehicleActions: ["start-trip"],
  recordPanels: ["trip"],
  historyKinds: ["TRIPS"],
  fields: ["entry.tripLink", "vehicle.lastTrip"],
  pageTabs: ["people.staff"],
  actions: {
    leave: { form: lazyScreen(() => import("../../activities/LeaveForm.js"), "LeaveForm"), needs: ["ASSETS"] },
    arrive: { form: lazyScreen(() => import("../../activities/ArriveForm.js"), "ArriveForm"), needs: ["ASSETS"] },
    // A whole trip is a long form, so it keeps its page.
    trip: { to: "/activities/record", needs: ["ASSETS"] },
  },
  importKinds: { PEOPLE: { icon: UserRound, listPath: "/more/persons" } },
  printForms: {
    "trip-sheet": {
      blank: {
        offered: canRecordActivities,
        build: async (context) => (await tripPapers()).blankTripPaper(context),
      },
      records: { offered: readsTrips, list: lazyScreen(() => import("../../activities/PrintTrips.js"), "PrintTrips") },
    },
  },
};
