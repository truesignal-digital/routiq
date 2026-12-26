import { activeSection, isSectionActive, type ShellSection } from "./sections.js";
import type { ModuleCode } from "@routiq/contracts";
import { pageOwner } from "../modules/manifest.js";

export interface Crumb {
  /** Translation key; this module stays free of i18n so it can be unit-tested. */
  labelKey: string;
  /** The record's own name (a trip's number), shown instead of `labelKey` once the screen has it. */
  label?: string;
  /** Where the crumb navigates. The trail's last crumb is the current page and has none. */
  to?: string;
  /** A page no section owns, which whoever reads this one can open too. */
  open?: true;
  /** The crumb naming the record a detail route shows. */
  record?: true;
}

interface PageTrail {
  /** Router path, `$param` segments matching any single segment. */
  pattern: string;
  /** Crumbs below the shell section, outermost first. */
  trail: readonly Crumb[];
  /**
   * The section key to file the page under when the viewer does not have the
   * section that owns the route: a driver has no Money, so their entry sits
   * under their truck (#584).
   */
  elsewhere?: string;
}

/**
 * What sits under a section, per route. Deliberately its own table rather than
 * a reuse of the finance tab list: the tabs are permission-filtered and no
 * longer include Saisie, but a breadcrumb has to name whatever page you are
 * actually looking at.
 */
export const PAGE_TRAILS: readonly PageTrail[] = [
  // The Dashboard's tabs (#666): Overview is Home itself, the others name their tab under it.
  { pattern: "/to-do", trail: [{ labelKey: "dashboard.tabs.todo" }] },
  { pattern: "/profit-by-vehicle", trail: [{ labelKey: "dashboard.tabs.vehicles" }] },
  { pattern: "/profit-by-branch", trail: [{ labelKey: "dashboard.tabs.branches" }] },
  { pattern: "/dashboards", trail: [{ labelKey: "dashboard.saved.title" }] },
  { pattern: "/assets/new", trail: [{ labelKey: "commands.register-asset.label" }] },
  { pattern: "/assets/codes", trail: [{ labelKey: "assets.codes.title" }] },
  // The module pages' tabs (#665): Overview is the section itself, the others
  // name their tab under it. Before the record patterns, or "list" reads as a
  // vehicle or a trip.
  { pattern: "/assets/list", trail: [{ labelKey: "assets.page.tabs.list" }] },
  { pattern: "/assets/documents", trail: [{ labelKey: "assets.page.tabs.documents" }] },
  { pattern: "/activities/list", trail: [{ labelKey: "activities.page.tabs.list" }] },
  { pattern: "/activities/planning", trail: [{ labelKey: "activities.page.tabs.planning" }] },
  { pattern: "/maintenance/problems", trail: [{ labelKey: "maintenance.page.tabs.problems" }] },
  { pattern: "/maintenance/work-orders", trail: [{ labelKey: "maintenance.page.tabs.work-orders" }] },
  { pattern: "/stock/parts", trail: [{ labelKey: "stock.page.tabs.parts" }] },
  { pattern: "/stock/counts", trail: [{ labelKey: "stock.page.tabs.counts" }] },
  { pattern: "/stock/movements", trail: [{ labelKey: "stock.page.tabs.movements" }] },
  { pattern: "/stock/orders", trail: [{ labelKey: "stock.page.tabs.orders" }] },
  {
    pattern: "/stock/orders/$orderId",
    trail: [
      { labelKey: "stock.page.tabs.orders", to: "/stock/orders" },
      { labelKey: "stock.orders.columns.number", record: true },
    ],
  },
  { pattern: "/stock/transfers", trail: [{ labelKey: "stock.page.tabs.transfers" }] },
  {
    pattern: "/stock/transfers/$transferId",
    trail: [
      { labelKey: "stock.page.tabs.transfers", to: "/stock/transfers" },
      { labelKey: "stock.transfers.columns.number", record: true },
    ],
  },
  // The vehicle workspace: its sections are tabs on one record, so every
  // section shares the record's crumb and the tabs say where you are.
  ...["", "/maintenance", "/money", "/trips", "/documents", "/history", "/details"].map((section) => ({
    pattern: `/assets/$assetId${section}`,
    trail: [{ labelKey: "assets.detail.breadcrumb", record: true as const }],
  })),
  // Before the $activityId pattern, or "record" reads as a trip.
  { pattern: "/activities/record", trail: [{ labelKey: "commands.record-journey-sheet.label" }] },
  {
    pattern: "/activities/$activityId",
    trail: [{ labelKey: "activities.detail.breadcrumb", record: true }],
  },
  { pattern: "/finance/record", trail: [{ labelKey: "finance.navigation.record" }] },
  // The page title keys, so the Money row names these pages once.
  // The Money page's tabs (#664): Overview is the section itself, the others
  // name their tab under it so a phone gets a step back up.
  { pattern: "/finance/entries", trail: [{ labelKey: "finance.page.tabs.entries" }] },
  { pattern: "/finance/approve", trail: [{ labelKey: "finance.page.tabs.approve" }] },
  { pattern: "/finance/owed", trail: [{ labelKey: "finance.page.tabs.owed" }] },
  { pattern: "/finance/suppliers", trail: [{ labelKey: "finance.page.tabs.suppliers" }] },
  {
    pattern: "/finance/entries/$entryId",
    trail: [
      { labelKey: "finance.page.tabs.entries", to: "/finance/entries" },
      { labelKey: "finance.entries.detail.breadcrumb", record: true },
    ],
    elsewhere: "assets",
  },
  // Redirects to the To approve tab; named the same in case a frame renders first.
  { pattern: "/finance/approvals", trail: [{ labelKey: "finance.page.tabs.approve" }] },
  { pattern: "/finance/periods", trail: [{ labelKey: "finance.page.tabs.months" }] },
  {
    pattern: "/finance/periods/$periodCode",
    trail: [
      { labelKey: "finance.page.tabs.months", to: "/finance/periods" },
      { labelKey: "finance.periods.columns.period", record: true },
    ],
  },
  { pattern: "/forms", trail: [{ labelKey: "forms.title" }] },
  { pattern: "/forms/$form", trail: [{ labelKey: "forms.columns.document", record: true }] },
  { pattern: "/my-settings", trail: [{ labelKey: "mySettings.title" }] },
  { pattern: "/more/people", trail: [{ labelKey: "persons.title" }] },
  { pattern: "/more/people/staff", trail: [{ labelKey: "persons.title" }] },
  { pattern: "/more/people/access", trail: [{ labelKey: "persons.title" }] },
  { pattern: "/more/suppliers", trail: [{ labelKey: "suppliers.title" }] },
  // Redirects to its tab of Company settings; named in case a frame renders first.
  { pattern: "/more/branches", trail: [{ labelKey: "branches.title" }] },
  { pattern: "/more/company", trail: [{ labelKey: "settings.title" }] },
  { pattern: "/more/import", trail: [{ labelKey: "settings.title", to: "/more/company" }, { labelKey: "imports.title" }] },
  {
    pattern: "/more/import/$importId",
    trail: [
      { labelKey: "settings.title", to: "/more/company" },
      { labelKey: "imports.title", to: "/more/import", open: true },
      { labelKey: "imports.record", record: true },
    ],
  },
];

function segments(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "");
}

function matchesPattern(pattern: string, pathname: string): boolean {
  const expected = segments(pattern);
  const actual = segments(pathname);
  if (expected.length !== actual.length) return false;
  return expected.every(
    (segment, index) => segment.startsWith("$") || segment === actual[index],
  );
}

function reachable(sections: readonly ShellSection[], to: string | undefined): boolean {
  return to === undefined || sections.some((section) => isSectionActive(section, to));
}

/**
 * `Accueil / <section> / <page>` for the current location. The last crumb is
 * always the page you are on and carries no `to`; everything before it links.
 * A viewer whose first page is a section has no Home to start from.
 * `recordLabel` names the record on a detail route; until the screen has
 * loaded it the crumb says what kind of record it is. With `enabledModules`,
 * a page whose module is off is named by that module's row (#617).
 */
export function breadcrumbTrail(
  sections: readonly ShellSection[],
  pathname: string,
  recordLabel?: string,
  enabledModules?: readonly ModuleCode[],
): Crumb[] {
  const crumbs: Crumb[] = sections.some(({ key }) => key === "home") ? [{ labelKey: "home.title", to: "/" }] : [];
  const owner = pageOwner(pathname);
  if (owner !== undefined && enabledModules !== undefined && !enabledModules.includes(owner.code)) {
    // ModulePageGate shows the module's not-included page in place of this
    // one, titled with the module's row; anything deeper would link into it.
    return [...crumbs, { labelKey: owner.row.labelKey }];
  }

  const page = PAGE_TRAILS.find(({ pattern }) => matchesPattern(pattern, pathname));
  const section =
    activeSection(sections, pathname) ?? sections.find(({ key }) => key === page?.elsewhere);
  // The home section is the crumb we just seeded; anything else nests under it.
  if (section !== undefined && section.key !== "home") {
    crumbs.push({ labelKey: section.labelKey, to: section.to });
  }

  if (page !== undefined) {
    crumbs.push(
      ...page.trail.filter(
        (crumb) =>
          // A page that is itself a sidebar row (People, Branches) is already named by its section crumb.
          crumb.labelKey !== section?.labelKey &&
          // A link into a place the viewer does not have would open a page they cannot use.
          (crumb.open === true || reachable(sections, crumb.to)),
      ),
    );
  }

  const last = crumbs[crumbs.length - 1];
  if (last !== undefined) {
    // You are already here; a link back to the current page is noise.
    const label = last.record === true ? recordLabel : undefined;
    crumbs[crumbs.length - 1] = {
      labelKey: last.labelKey,
      ...(last.record === true && { record: true }),
      ...(label !== undefined && { label }),
    };
  }

  return crumbs;
}
