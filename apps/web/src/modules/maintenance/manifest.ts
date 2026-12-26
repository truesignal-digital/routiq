import { lazy } from "react";
import { Wrench } from "lucide-react";
import type { Role } from "@routiq/contracts";
import { maintenanceQueryKey } from "../../maintenance/query-key.js";
import { canReportIssues } from "../../maintenance/permissions.js";
import { lazyScreen } from "../../shell/lazy-screen.js";
import type { WebModuleManifest } from "../manifest.js";
import { problemReportPapers } from "../../maintenance/papers.js";

const WORKSHOP_PAGE_ROLES: readonly Role[] = ["DIRECTOR", "ADMIN", "TECHNICIAN"];

/**
 * Maintenance: problems reported on vehicles and the work orders that fix
 * them (contract: `MODULE_MANIFESTS` in `@routiq/contracts`). Everything below
 * goes away with the module, for every role.
 */
export const maintenanceManifest: WebModuleManifest = {
  code: "MAINTENANCE",
  // A work order is on a vehicle, and its cost lines are money entries.
  // A work order shows the parts it took from the store (Stock), while Stock is on.
  uses: ["ASSETS", "FINANCE", "INVENTORY"],
  navRows: [
    {
      key: "maintenance",
      group: "daily",
      place: { after: "activities" },
      labelKey: "maintenance.title",
      to: "/maintenance",
      icon: Wrench,
      // role-config: the workshop page is for the people who run repairs.
      reads: (role) => WORKSHOP_PAGE_ROLES.includes(role),
      // Opens the Problems tab on the open ones (#665).
      count: {
        key: "maintenanceNew",
        labelKey: "shell.counts.maintenanceNew",
        to: "/maintenance/problems",
        search: { status: "OPEN" },
      },
    },
  ],
  navCounts: [{ key: "maintenanceNew", listKey: maintenanceQueryKey }],
  // Home has no workshop card yet.
  homeCards: [],
  vehicleTabs: ["maintenance"],
  vehicleActions: [
    "report-issue",
    "create-work-order",
    "approve-work-order",
    "complete-work-order",
    "approve-completion",
    "cancel-work-order",
    "release",
  ],
  recordPanels: ["work_order", "issue"],
  historyKinds: ["MAINTENANCE"],
  fields: ["entry.workOrderLink", "assets.attentionGrounding"],
  pageTabs: [],
  actions: {
    problem: { form: lazyScreen(() => import("../../maintenance/ReportProblemForm.js"), "ReportIssueForm"), needs: ["ASSETS"] },
    repair: { form: lazyScreen(() => import("../../maintenance/CreateWorkOrderForm.js"), "CreateWorkOrderForm"), needs: ["ASSETS"] },
    "finish-repair": {
      form: lazyScreen(() => import("../../maintenance/FinishRepair.js"), "FinishRepair"),
      needs: ["ASSETS"],
    },
  },
  printForms: {
    "problem-report": {
      blank: {
        offered: canReportIssues,
        build: async (context, source) =>
          (await problemReportPapers()).blankProblemReport(context, source),
      },
    },
    "work-order": {
      records: {
        // role-config: Finance approves what a repair costs, so it prints the paper that says so.
        offered: (role) => role === "FINANCE" || WORKSHOP_PAGE_ROLES.includes(role),
        list: lazyScreen(() => import("../../maintenance/PrintWorkOrders.js"), "PrintWorkOrders"),
      },
    },
  },
  vehicleStatus: lazy(() => import("../../maintenance/VehicleRepairSteps.js")),
  vehicleForms: {
    "report-issue": lazy(() => import("../../maintenance/VehicleReportProblem.js").then((module) => ({ default: module.VehicleReportProblem }))),
  },
};
