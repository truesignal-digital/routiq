import type { QueryClient } from "@tanstack/react-query";
import type { StockMovementKind, TransferOrderStatus } from "@routiq/contracts";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
  type ParsedLocation,
} from "@tanstack/react-router";
import { z } from "zod";
import {
  ACTIVITY_MISSING_FILTERS,
  activityCompleteness,
  activityStatus,
  ASSET_AVAILABILITY_FILTERS,
  financialEntryFilters,
  issueStatus,
  IMPORT_KIND_CODES,
  OWED_KINDS,
  PURCHASE_ORDER_STATUSES,
  VEHICLE_HISTORY_KINDS,
  workOrderStatus,
  workspaceSlug,
} from "@routiq/contracts";
import { sessionStore } from "./auth/store.js";
import { LoginScreen } from "./screens/LoginScreen.js";
import { PANEL_PATTERN } from "./vehicle/model.js";
import { connectBackButton } from "./lib/back-button.js";
import { queryClient } from "./lib/query-client.js";
import { FLEET_DOCUMENT_FILTERS } from "./overview/fleet-documents.js";
import { OVERVIEW_RANGE_PARAMS } from "./overview/range-params.js";
// Static, unlike the shell: a skeleton must draw the moment a screen is
// pending, and these add almost nothing the sign-in page does not carry.
import {
  HomeSkeleton,
  ModuleListSkeleton,
  RecordSkeleton,
  RecordWorkspaceSkeleton,
  SettingsListSkeleton,
  TabSkeleton,
  WideRecordSkeleton,
} from "./components/page-skeletons.js";
import { IMPORT_STEPS } from "./imports/stepNames.js";
import { paperFiles } from "./print/lazy-paper.js";
import { ScreenError, ScreenPending, SectionError } from "./shell/RoutePending.js";
import { lazyScreen, retryFailedScreens } from "./shell/lazy-screen.js";

/**
 * Every screen but sign-in loads on demand, so the first page a phone opens
 * carries only the login screen (#480). Route definitions stay here: redirects
 * and search validation run before a screen's code arrives.
 */
const AssetRegisterScreen = lazyScreen(() => import("./screens/AssetRegisterScreen.js"), "AssetRegisterScreen");
const AssetCodesScreen = lazyScreen(() => import("./assets/codes/AssetCodesScreen.js"), "AssetCodesScreen");
// The Trucks page's frame, its Overview and its list load as one chunk, like
// the Money tabs (#664); the Documents tab is the Documents module's own file.
const TrucksFrame = lazyScreen(() => import("./assets/TrucksPage.js"), "TrucksFrame");
const TrucksOverview = lazyScreen(() => import("./assets/TrucksPage.js"), "TrucksOverview");
const AssetsStub = lazyScreen(() => import("./assets/TrucksPage.js"), "AssetsStub");
const FleetDocumentsTab = lazyScreen(() => import("./documents/FleetDocumentsTab.js"), "FleetDocumentsTab");
const CompanySettingsScreen = lazyScreen(() => import("./screens/CompanySettingsScreen.js"), "CompanySettingsScreen");
const ImportsScreen = lazyScreen(() => import("./imports/ImportsScreen.js"), "ImportsScreen");
const ImportScreen = lazyScreen(() => import("./imports/ImportScreen.js"), "ImportScreen");
const DashboardScreen = lazyScreen(() => import("./screens/DashboardScreen.js"), "DashboardScreen");
const DashboardTodoPage = lazyScreen(() => import("./screens/FinanceDashboard.js"), "DashboardTodoPage");
const DashboardHome = lazyScreen(() => import("./screens/FinanceDashboard.js"), "DashboardHome");
const ProfitByVehiclePage = lazyScreen(() => import("./screens/FinanceDashboard.js"), "ProfitByVehiclePage");
const ProfitByBranchPage = lazyScreen(() => import("./screens/FinanceDashboard.js"), "ProfitByBranchPage");
const MyDashboardsScreen = lazyScreen(() => import("./screens/FinanceDashboards.js"), "MyDashboardsScreen");
const ChoosePinScreen = lazyScreen(() => import("./screens/ChoosePinScreen.js"), "ChoosePinScreen");
const MySettingsScreen = lazyScreen(() => import("./screens/MySettingsScreen.js"), "MySettingsScreen");
const FormsScreen = lazyScreen(() => import("./screens/FormsScreen.js"), "FormsScreen");
const FormRecordsScreen = lazyScreen(() => import("./screens/FormRecordsScreen.js"), "FormRecordsScreen");
const PeopleScreen = lazyScreen(() => import("./screens/PeopleScreen.js"), "PeopleScreen");
const PersonsScreen = lazyScreen(() => import("./screens/PersonsScreen.js"), "PersonsScreen");
const SuppliersScreen = lazyScreen(() => import("./screens/SuppliersScreen.js"), "SuppliersScreen");
const UsersScreen = lazyScreen(() => import("./screens/UsersScreen.js"), "UsersScreen");
const FinanceRecordScreen = lazyScreen(() => import("./screens/FinancePage.js"), "FinanceRecordScreen");
const FinanceEntriesScreen = lazyScreen(() => import("./screens/FinancePage.js"), "FinanceEntriesScreen");
const FinanceScreen = lazyScreen(() => import("./screens/FinancePage.js"), "FinanceScreen");
const FinanceOverviewScreen = lazyScreen(() => import("./screens/FinancePage.js"), "FinanceOverviewScreen");
const FinanceApproveScreen = lazyScreen(() => import("./screens/FinancePage.js"), "FinanceApproveScreen");
const FinanceOwedScreen = lazyScreen(() => import("./screens/FinancePage.js"), "FinanceOwedScreen");
const FinanceSuppliersScreen = lazyScreen(() => import("./screens/FinancePage.js"), "FinanceSuppliersScreen");
const TripsFrame = lazyScreen(() => import("./activities/TripsPage.js"), "TripsFrame");
const TripsOverview = lazyScreen(() => import("./activities/TripsPage.js"), "TripsOverview");
const ActivitiesScreen = lazyScreen(() => import("./activities/TripsPage.js"), "ActivitiesScreen");
const PlanningTab = lazyScreen(() => import("./scheduling/PlanningTab.js"), "PlanningTab");
const MaintenanceScreen = lazyScreen(() => import("./screens/MaintenanceScreen.js"), "MaintenanceScreen");
const StockScreen = lazyScreen(() => import("./screens/StockScreen.js"), "StockScreen");
const OrdersTab = lazyScreen(() => import("./purchasing/OrdersTab.js"), "OrdersTab");
const PurchaseOrderDetailScreen = lazyScreen(() => import("./screens/PurchaseOrderDetailScreen.js"), "PurchaseOrderDetailScreen");
const TransfersTab = lazyScreen(() => import("./stock/TransfersTab.js"), "TransfersTab");
const TransferOrderDetailScreen = lazyScreen(() => import("./screens/TransferOrderDetailScreen.js"), "TransferOrderDetailScreen");
const ActivityDetailScreen = lazyScreen(() => import("./screens/ActivityDetailScreen.js"), "ActivityDetailScreen");
const ActivitySheetScreen = lazyScreen(() => import("./screens/ActivitySheetScreen.js"), "ActivitySheetScreen");
const FinanceEntryDetailScreen = lazyScreen(() => import("./screens/FinanceEntryDetailScreen.js"), "FinanceEntryDetailScreen");
const FinancePeriodsScreen = lazyScreen(() => import("./screens/FinancePeriodsScreen.js"), "FinancePeriodsScreen");
const FinancePeriodScreen = lazyScreen(() => import("./screens/FinancePeriodScreen.js"), "FinancePeriodScreen");
// The shell arrives with the installed module manifests (`modules/app-shell.ts`): sign-in needs neither.
const AppShell = lazyScreen(() => import("./modules/app-shell.js"), "AppShell");
// On demand like the shell: the sign-in page carries neither (#495).
const ShellPending = lazyScreen(() => import("./shell/ShellPending.js"), "ShellPending");
const VehicleWorkspaceScreen = lazyScreen(() => import("./vehicle/VehicleWorkspaceScreen.js"), "VehicleWorkspaceScreen");
const DetailsTab = lazyScreen(() => import("./vehicle/tabs/DetailsTab.js"), "DetailsTab");
const DocumentsTab = lazyScreen(() => import("./vehicle/tabs/DocumentsTab.js"), "DocumentsTab");
const HistoryTab = lazyScreen(() => import("./vehicle/tabs/HistoryTab.js"), "HistoryTab");
const MaintenanceTab = lazyScreen(() => import("./vehicle/tabs/MaintenanceTab.js"), "MaintenanceTab");
const MoneyTab = lazyScreen(() => import("./vehicle/tabs/MoneyTab.js"), "MoneyTab");
const NowTab = lazyScreen(() => import("./vehicle/tabs/NowTab.js"), "NowTab");
const TripsTab = lazyScreen(() => import("./vehicle/tabs/TripsTab.js"), "TripsTab");

/** What every route's loader receives: the one Query cache the screens read too. */
export interface RouterContext {
  queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()();

/** The page's own address, not one of its tabs: where an old filtered link used to land. */
function isBarePath(pathname: string, path: string): boolean {
  return pathname === path || pathname === `${path}/`;
}

/**
 * #665: each list's tiles moved into its page's Overview, which now owns the
 * bare address. An old filtered link (a bookmark, a notification) still lands
 * on the list tab with the same filter; the bare address opens the Overview.
 */
function sendOldTrucksListLinks({ location }: { location: ParsedLocation }): void {
  const search = location.search as { status?: unknown };
  if (isBarePath(location.pathname, "/assets") && (search.status === "IN_SERVICE" || search.status === "ATTENTION")) {
    throw redirect({ to: "/assets/list", search: { status: search.status }, replace: true });
  }
}

const TRIP_LIST_FILTERS = ["status", "completeness", "from", "to", "missing"] as const;

const tripListSearch = z.object({
  status: activityStatus.optional().catch(undefined),
  completeness: activityCompleteness.optional().catch(undefined),
  from: z.iso.date().optional().catch(undefined),
  to: z.iso.date().optional().catch(undefined),
  missing: z.enum(ACTIVITY_MISSING_FILTERS).optional().catch(undefined),
  assetId: z.uuid().optional().catch(undefined),
});

function sendOldTripsListLinks({ location }: { location: ParsedLocation }): void {
  const search = location.search as Record<string, unknown>;
  if (isBarePath(location.pathname, "/activities") && TRIP_LIST_FILTERS.some((key) => search[key] !== undefined)) {
    throw redirect({ to: "/activities/list", search: tripListSearch.parse(search), replace: true });
  }
}

/** The Problems tab was `?tab=issues`; Work orders was the page's default tab. */
function sendOldMaintenanceListLinks({ location }: { location: ParsedLocation }): void {
  const search = location.search as { tab?: unknown; status?: unknown; issueStatus?: unknown };
  if (!isBarePath(location.pathname, "/maintenance")) return;
  if (search.tab === "issues" || search.issueStatus !== undefined) {
    const status = issueStatus.safeParse(search.issueStatus);
    throw redirect({ to: "/maintenance/problems", search: status.success ? { status: status.data } : {}, replace: true });
  }
  if (search.tab === "work-orders" || search.status !== undefined) {
    const status = workOrderStatus.safeParse(search.status);
    throw redirect({ to: "/maintenance/work-orders", search: status.success ? { status: status.data } : {}, replace: true });
  }
}

/**
 * Each screen's loader starts its first view's reads (routes/*.loader.ts,
 * #496), its module loaded on demand like the screen and fetched with the
 * screens in the background (preloadScreens), so moving around offline needs
 * no code.
 */
const LOADERS = {
  home: () => import("./routes/home.loader.js"),
  assets: () => import("./routes/assets.loader.js"),
  vehicle: () => import("./routes/vehicle.loader.js"),
  activities: () => import("./routes/activities.loader.js"),
  finance: () => import("./routes/finance.loader.js"),
  maintenance: () => import("./routes/maintenance.loader.js"),
  stock: () => import("./routes/stock.loader.js"),
  purchasing: () => import("./routes/purchasing.loader.js"),
  suppliers: () => import("./routes/suppliers.loader.js"),
  imports: () => import("./routes/imports.loader.js"),
};

/**
 * A loader never fails or holds a navigation. Offline its module may be
 * missing (and a failed fetch stays failed for the page's life) and its reads
 * would wait for the connection, so the screen opens at once and shows its
 * own loading state; a read that fails is left to the screen.
 *
 * A page whose module is off starts no reads: ModulePageGate shows "not
 * included" instead, and every read would be refused (#326). Each loader
 * still checks the member's role for its own reads.
 */
function startReads(args: ReadArgs, run: () => Promise<void>): Promise<void> | undefined {
  if (!navigator.onLine) return undefined;
  return import("./modules/app-shell.js")
    .then(({ pageModuleOn }) => pageModuleOn(args.context.queryClient, args.location.pathname))
    .then((on) => (on ? run() : undefined))
    .catch(() => undefined);
}

interface ReadArgs {
  context: RouterContext;
  location: { pathname: string };
}

/** Where to go once signed in with one's own PIN; `appPage` decides what is accepted. */
const afterSignInSearch = z.object({ redirect: z.string().optional().catch(undefined) });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: afterSignInSearch,
  beforeLoad: () => {
    if (sessionStore.getActive()) throw redirect({ to: "/" });
  },
  component: LoginScreen,
});

/** A PIN someone else set is replaced here before the shell opens (owner decision 2026-12-14). */
const choosePinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/choose-pin",
  validateSearch: afterSignInSearch,
  beforeLoad: ({ search }) => {
    if (!sessionStore.getActive()) throw redirect({ to: "/login", search });
  },
  component: ChoosePinScreen,
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: ({ location }) => {
    const session = sessionStore.getActive();
    if (!session) {
      throw redirect({ to: "/login", search: { redirect: location.href } });
    }
    // Before any loader starts a read the API would refuse (PIN_CHANGE_REQUIRED).
    if (session.pinChangeRequired) throw redirect({ to: "/choose-pin", search: { redirect: location.href } });
  },
  loader: ({ context, location }) =>
    import("./shell/shell-loader.js").then(({ loadShell }) => loadShell(context.queryClient, location.href)),
  // The frame shows at once, sized like the shell, so the shell replaces it
  // without moving anything (#495); waiting on a timer would leave a blank page.
  pendingComponent: ShellPending,
  pendingMs: 0,
  pendingMinMs: 0,
  component: AppShell,
});

/**
 * Home and the pages under it: To do, profit by vehicle and by branch, and
 * the dashboards people arranged (DashboardScreen decides who gets which).
 * The money pages share the period, this month being the bare address.
 */
const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  id: "home",
  validateSearch: z.object({
    range: z.enum(OVERVIEW_RANGE_PARAMS).optional().catch(undefined),
    // One of the viewer's own dashboards (#770). An older link's `money` or `fleet` opens the Dashboard.
    dashboard: z.uuid().optional().catch(undefined),
  }),
  loader: (args) => startReads(args, () => LOADERS.home().then((load) => load.home(args))),
  pendingComponent: HomeSkeleton,
  component: DashboardScreen,
});

const indexRoute = createRoute({
  getParentRoute: () => homeRoute,
  path: "/",
  loaderDeps: ({ search }) => ({ range: search.range, dashboard: search.dashboard }),
  loader: (args) => startReads(args, () => LOADERS.home().then((load) => load.dashboardOverview(args))),
  component: DashboardHome,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const dashboardTodoRoute = createRoute({
  getParentRoute: () => homeRoute,
  path: "/to-do",
  loader: (args) => startReads(args, () => LOADERS.home().then((load) => load.dashboardTodo(args))),
  component: DashboardTodoPage,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const dashboardVehiclesRoute = createRoute({
  getParentRoute: () => homeRoute,
  path: "/profit-by-vehicle",
  loaderDeps: ({ search }) => ({ range: search.range }),
  loader: (args) => startReads(args, () => LOADERS.home().then((load) => load.dashboardMoney(args))),
  component: ProfitByVehiclePage,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const dashboardBranchesRoute = createRoute({
  getParentRoute: () => homeRoute,
  path: "/profit-by-branch",
  loaderDeps: ({ search }) => ({ range: search.range }),
  loader: (args) => startReads(args, () => LOADERS.home().then((load) => load.dashboardMoney(args))),
  component: ProfitByBranchPage,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const myDashboardsRoute = createRoute({
  getParentRoute: () => homeRoute,
  path: "/dashboards",
  loader: (args) => startReads(args, () => LOADERS.home().then((load) => load.myDashboards(args))),
  component: MyDashboardsScreen,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

/**
 * The Trucks page (#665): one header over Overview, Trucks and Documents, each
 * tab a child route with its own address. The truck's own page and the
 * register form sit outside the frame.
 */
const assetsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/assets",
  beforeLoad: sendOldTrucksListLinks,
  component: TrucksFrame,
  pendingComponent: ModuleListSkeleton,
});

const assetsOverviewRoute = createRoute({
  getParentRoute: () => assetsRoute,
  path: "/",
  loader: (args) => startReads(args, () => LOADERS.assets().then((load) => load.trucksOverview(args))),
  component: TrucksOverview,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const assetsListRoute = createRoute({
  getParentRoute: () => assetsRoute,
  path: "list",
  // The Overview's tiles filter the list through the URL, so a tile's view is
  // a link that survives reload and back (#302).
  validateSearch: z.object({
    status: z.enum(["IN_SERVICE", "ATTENTION"]).optional().catch(undefined),
    availability: z.enum(ASSET_AVAILABILITY_FILTERS).optional().catch(undefined),
    category: z.string().optional().catch(undefined),
    search: z.string().optional().catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: (args) => startReads(args, () => LOADERS.assets().then((load) => load.assets(args))),
  pendingComponent: TabSkeleton,
  component: AssetsStub,
  errorComponent: SectionError,
});

// The Documents module's tab on the Trucks page (`PAGE_TABS`).
const assetsDocumentsRoute = createRoute({
  getParentRoute: () => assetsRoute,
  path: "documents",
  validateSearch: z.object({
    expiry: z.enum(FLEET_DOCUMENT_FILTERS).optional().catch(undefined),
  }),
  component: FleetDocumentsTab,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const assetsNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/assets/new",
  pendingComponent: ScreenPending,
  component: AssetRegisterScreen,
});

/** The vehicle import became one of the kinds on the Import page (ADR-0021); old links keep working. */
const assetsImportRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/assets/import",
  beforeLoad: () => {
    throw redirect({ to: "/more/import", search: { kind: "VEHICLES" }, replace: true });
  },
});

const assetsCodesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/assets/codes",
  loader: (args) => startReads(args, () => LOADERS.assets().then((load) => load.assetCodes(args))),
  pendingComponent: ScreenPending,
  component: AssetCodesScreen,
});

/**
 * The vehicle workspace: the page is the vehicle, its sections are child
 * routes, and everything a link should reproduce lives in the URL — the record
 * open in the panel and the month the money is read for. An invalid value is
 * dropped rather than failing the page.
 */
const assetDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/assets/$assetId",
  validateSearch: z.object({
    /** The company a printed code names (#768). The router reads an all-digit one as a number. */
    company: z.union([workspaceSlug, z.number()]).optional().catch(undefined),
    panel: z.string().regex(PANEL_PATTERN).optional().catch(undefined),
    period: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional()
      .catch(undefined),
  }),
  loader: (args) => startReads(args, () => LOADERS.vehicle().then((load) => load.vehicle(args))),
  pendingComponent: RecordWorkspaceSkeleton,
  component: VehicleWorkspaceScreen,
});

const vehicleNowRoute = createRoute({
  getParentRoute: () => assetDetailRoute,
  path: "/",
  loader: (args) => startReads(args, () => LOADERS.vehicle().then((load) => load.vehicleNow(args))),
  component: NowTab,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const vehicleMaintenanceRoute = createRoute({
  getParentRoute: () => assetDetailRoute,
  path: "maintenance",
  component: MaintenanceTab,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const vehicleMoneyRoute = createRoute({
  getParentRoute: () => assetDetailRoute,
  path: "money",
  validateSearch: z.object({
    entries: z.enum(["posted", "review", "rejected"]).optional().catch(undefined),
    direction: z.enum(["EXPENSE", "REVENUE"]).optional().catch(undefined),
    evidence: z.literal("missing").optional().catch(undefined),
  }),
  component: MoneyTab,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const vehicleTripsRoute = createRoute({
  getParentRoute: () => assetDetailRoute,
  path: "trips",
  component: TripsTab,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

// The old asset documents screen lived at this same URL, so its links and its
// route id keep working as the Documents section.
const vehicleDocumentsRoute = createRoute({
  getParentRoute: () => assetDetailRoute,
  path: "documents",
  component: DocumentsTab,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const vehicleHistoryRoute = createRoute({
  getParentRoute: () => assetDetailRoute,
  path: "history",
  validateSearch: z.object({
    kind: z.enum(VEHICLE_HISTORY_KINDS).optional().catch(undefined),
    person: z.uuid().optional().catch(undefined),
    from: z.iso.date().optional().catch(undefined),
    to: z.iso.date().optional().catch(undefined),
  }),
  component: HistoryTab,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const vehicleDetailsRoute = createRoute({
  getParentRoute: () => assetDetailRoute,
  path: "details",
  component: DetailsTab,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

/**
 * The Money page (#664): one header over its tabs, each tab a child route with
 * its own address — Overview at `/finance`, then the others. Recording an entry
 * opens its panel over the Entries tab. The entry page and the old approvals
 * link sit outside the frame.
 */
const financeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/finance",
  // The waiting view became the To approve tab: an old
  // `/finance/entries?view=waiting` link lands there. Here rather than on the
  // Entries route, which then always renders the address it was given.
  beforeLoad: ({ location }) => {
    const search = location.search as { view?: unknown; branch?: unknown };
    if (location.pathname === "/finance/entries" && search.view === "waiting") {
      throw redirect({
        to: "/finance/approve",
        search: search.branch === "all" ? { branch: "all" } : {},
        replace: true,
      });
    }
  },
  pendingComponent: ModuleListSkeleton,
  component: FinanceScreen,
});

const financeOverviewRoute = createRoute({
  getParentRoute: () => financeRoute,
  path: "/",
  // The range picker; this month is the bare address.
  validateSearch: z.object({
    range: z.enum(OVERVIEW_RANGE_PARAMS).optional().catch(undefined),
  }),
  loaderDeps: ({ search }) => ({ range: search.range }),
  loader: (args) => startReads(args, () => LOADERS.home().then((load) => load.moneyOverview(args))),
  component: FinanceOverviewScreen,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const financeRecordRoute = createRoute({
  getParentRoute: () => financeRoute,
  path: "record",
  component: FinanceRecordScreen,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const financeEntriesRoute = createRoute({
  getParentRoute: () => financeRoute,
  path: "entries",
  // `branch=all` arrives from an overflow line that has already named the
  // work outside the shell's agency. An old `view=waiting` link is sent on to
  // To approve by the Money route above.
  validateSearch: financialEntryFilters.omit({ branchId: true }).extend({
    view: z.enum([...financialEntryFilters.shape.view.unwrap().options, "waiting"]).optional().catch(undefined),
    branch: z.literal("all").optional().catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: (args) => startReads(args, () => LOADERS.finance().then((load) => load.financeEntries(args))),
  pendingComponent: TabSkeleton,
  component: FinanceEntriesScreen,
  errorComponent: SectionError,
});

const financeApproveRoute = createRoute({
  getParentRoute: () => financeRoute,
  path: "approve",
  // One branch, or `all` whichever the shell is on; without it the queue follows the shell.
  validateSearch: z.object({ branch: z.union([z.literal("all"), z.uuid()]).optional().catch(undefined) }),
  component: FinanceApproveScreen,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

// What is owed after a repair (#891). `pay` opens one payment, from a To do row.
const financeOwedRoute = createRoute({
  getParentRoute: () => financeRoute,
  path: "owed",
  validateSearch: z.object({
    kind: z.enum(OWED_KINDS).optional().catch(undefined),
    q: z.string().trim().min(1).max(80).optional().catch(undefined),
    pay: z.uuid().optional().catch(undefined),
    branch: z.literal("all").optional().catch(undefined),
  }),
  loaderDeps: ({ search: { kind, q, branch } }) => ({ kind, q, branch }),
  loader: (args) => startReads(args, () => LOADERS.finance().then((load) => load.financeOwed(args))),
  component: FinanceOwedScreen,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

// Spend per supplier for a month (#754); the bare address is this month.
const financeSuppliersRoute = createRoute({
  getParentRoute: () => financeRoute,
  path: "suppliers",
  validateSearch: z.object({
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional()
      .catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: (args) => startReads(args, () => LOADERS.finance().then((load) => load.financeSupplierSpend(args))),
  component: FinanceSuppliersScreen,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

// The accounting months (#895), and one month opened (#890).
const financePeriodsRoute = createRoute({
  getParentRoute: () => financeRoute,
  path: "periods",
  component: FinancePeriodsScreen,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const financePeriodRoute = createRoute({
  getParentRoute: () => financeRoute,
  path: "periods/$periodCode",
  loader: (args) => startReads(args, () => LOADERS.finance().then((load) => load.financePeriod(args))),
  component: FinancePeriodScreen,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

/**
 * The Trips page (#665): one header over Overview, Trips and, while
 * Scheduling is on, Planning. A trip's page and its sheet sit outside.
 */
const activitiesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/activities",
  beforeLoad: sendOldTripsListLinks,
  component: TripsFrame,
  pendingComponent: ModuleListSkeleton,
});

const activitiesOverviewRoute = createRoute({
  getParentRoute: () => activitiesRoute,
  path: "/",
  loader: (args) => startReads(args, () => LOADERS.activities().then((load) => load.tripsOverview(args))),
  component: TripsOverview,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const activitiesListRoute = createRoute({
  getParentRoute: () => activitiesRoute,
  path: "list",
  validateSearch: tripListSearch,
  loaderDeps: ({ search }) => search,
  loader: (args) => startReads(args, () => LOADERS.activities().then((load) => load.activities(args))),
  pendingComponent: TabSkeleton,
  component: ActivitiesScreen,
  errorComponent: SectionError,
});

// The Scheduling module's tab on the Trips page (`PAGE_TABS`).
const activitiesPlanningRoute = createRoute({
  getParentRoute: () => activitiesRoute,
  path: "planning",
  component: PlanningTab,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const activityRecordRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/activities/record",
  // A tile on the home screen can open the sheet already on the right flavour.
  // "Start a trip" on a vehicle names the vehicle, so the sheet opens with it.
  validateSearch: z.object({
    template: z.enum(["journey", "haulage"]).optional(),
    assetId: z.uuid().optional().catch(undefined),
  }),
  pendingComponent: ScreenPending,
  component: ActivitySheetScreen,
});

const activityDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/activities/$activityId",
  // `tab` is the record page's open tab (#662); Overview has none.
  validateSearch: z.object({
    tab: z.enum(["legs", "money", "history"]).optional().catch(undefined),
  }),
  pendingComponent: WideRecordSkeleton,
  component: ActivityDetailScreen,
});

// The router reads a bare number as one: "OT-12" typed as "12" is still words.
const listSearchText = z.union([z.string(), z.number().transform(String)]).optional().catch(undefined);

/**
 * The Maintenance page (#665): Overview, Problems and Work orders, each with
 * its own address. One screen draws all three, because the header's buttons
 * and the rows' actions open the same dialogs; the child routes carry the
 * addresses and each tab's filters.
 */
const maintenanceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/maintenance",
  // The problem or repair open over the tab, so Back closes it and the tab stays where it was.
  validateSearch: z.object({ panel: z.string().regex(PANEL_PATTERN).optional().catch(undefined) }),
  beforeLoad: sendOldMaintenanceListLinks,
  loader: (args) => startReads(args, () => LOADERS.maintenance().then((load) => load.maintenance(args))),
  pendingComponent: ModuleListSkeleton,
  component: MaintenanceScreen,
});

const maintenanceOverviewRoute = createRoute({
  getParentRoute: () => maintenanceRoute,
  path: "/",
  loader: (args) => startReads(args, () => LOADERS.maintenance().then((load) => load.maintenanceOverview(args))),
});

const maintenanceProblemsRoute = createRoute({
  getParentRoute: () => maintenanceRoute,
  path: "problems",
  validateSearch: z.object({
    status: issueStatus.optional().catch(undefined),
    only: z.enum(["to-plan"]).optional().catch(undefined),
    taker: z.enum(["me", "nobody"]).optional().catch(undefined),
    safety: z.enum(["critical"]).optional().catch(undefined),
    search: listSearchText,
  }),
  loaderDeps: ({ search: { status, only, taker, safety, search } }) => ({ status, only, taker, safety, search }),
  loader: (args) => startReads(args, () => LOADERS.maintenance().then((load) => load.maintenanceProblems(args))),
});

const maintenanceWorkOrdersRoute = createRoute({
  getParentRoute: () => maintenanceRoute,
  path: "work-orders",
  validateSearch: z.object({
    status: workOrderStatus.optional().catch(undefined),
    // A word, not `true`: the router reads a bare `true` as a boolean.
    only: z.enum(["open", "to-approve"]).optional().catch(undefined),
    search: listSearchText,
  }),
  loaderDeps: ({ search: { status, only, search } }) => ({ status, only, search }),
  loader: (args) => startReads(args, () => LOADERS.maintenance().then((load) => load.maintenanceWorkOrders(args))),
});

/**
 * The Stock page (#753, #760): Overview at the bare address, then Parts and
 * Movements, each with its own address. The screen sends a role that does
 * not read the store's value from the Overview to Parts.
 */
const stockRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/stock",
  pendingComponent: ModuleListSkeleton,
  component: StockScreen,
});

const stockOverviewRoute = createRoute({
  getParentRoute: () => stockRoute,
  path: "/",
  loader: (args) => startReads(args, () => LOADERS.stock().then((load) => load.stockOverview(args))),
});

const stockPartsRoute = createRoute({
  getParentRoute: () => stockRoute,
  path: "parts",
  // Words, not `true`: the router reads a bare `true` as a boolean.
  validateSearch: z.object({
    show: z.enum(["all", "negative", "low"]).optional().catch(undefined),
    q: z.string().optional().catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: (args) => startReads(args, () => LOADERS.stock().then((load) => load.stockParts(args))),
});

/** Stock › Counts (#759): every count by default; `status` narrows to those to approve, to count again or decided, `decide` opens one waiting count. */
const stockCountsRoute = createRoute({
  getParentRoute: () => stockRoute,
  path: "counts",
  validateSearch: z.object({
    status: z.enum(["SUBMITTED", "RECOUNT", "APPROVED", "REJECTED"]).optional().catch(undefined),
    decide: z.uuid().optional().catch(undefined),
  }),
  loaderDeps: ({ search: { status } }) => ({ status }),
  loader: (args) => startReads(args, () => LOADERS.stock().then((load) => load.stockCounts(args))),
});

const stockMovementsRoute = createRoute({
  getParentRoute: () => stockRoute,
  path: "movements",
  // The kinds spelled here, not imported: the contract's module carries the
  // receipt schemas, which would join the first load.
  validateSearch: z.object({
    kind: z
      .enum(["RECEIPT", "RECEIPT_REVERSAL", "ISSUE", "RETURN", "ADJUSTMENT", "TRANSFER_OUT", "TRANSFER_IN"] as const satisfies readonly StockMovementKind[])
      .optional()
      .catch(undefined),
    part: z.uuid().optional().catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: (args) => startReads(args, () => LOADERS.stock().then((load) => load.stockMovements(args))),
});

// The Purchasing module's tab on the Stock page (`PAGE_TABS`).
const stockOrdersRoute = createRoute({
  getParentRoute: () => stockRoute,
  path: "orders",
  validateSearch: z.object({ status: z.enum(PURCHASE_ORDER_STATUSES).optional().catch(undefined) }),
  loaderDeps: ({ search }) => search,
  loader: (args) => startReads(args, () => LOADERS.purchasing().then((load) => load.purchaseOrders(args))),
  component: OrdersTab,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const purchaseOrderDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/stock/orders/$orderId",
  // `tab` is the record page's open tab; Lines has none. `open` starts on the delivery form.
  validateSearch: z.object({
    tab: z.enum(["deliveries", "history"]).optional().catch(undefined),
    open: z.enum(["receive"]).optional().catch(undefined),
  }),
  loader: (args) => startReads(args, () => LOADERS.purchasing().then((load) => load.purchaseOrder(args))),
  pendingComponent: RecordSkeleton,
  component: PurchaseOrderDetailScreen,
});

const stockTransfersRoute = createRoute({
  getParentRoute: () => stockRoute,
  path: "transfers",
  validateSearch: z.object({
    status: z
      .enum(["WAITING_APPROVAL", "APPROVED", "IN_TRANSIT", "COMPLETE", "REJECTED", "CANCELLED"] as const satisfies readonly TransferOrderStatus[])
      .optional()
      .catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: (args) => startReads(args, () => LOADERS.stock().then((load) => load.transferOrders(args))),
  component: TransfersTab,
  pendingComponent: TabSkeleton,
  errorComponent: SectionError,
});

const transferOrderDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/stock/transfers/$transferId",
  validateSearch: z.object({ tab: z.enum(["history"]).optional().catch(undefined) }),
  loader: (args) => startReads(args, () => LOADERS.stock().then((load) => load.transferOrder(args))),
  pendingComponent: RecordSkeleton,
  component: TransferOrderDetailScreen,
});

const financeEntryDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/finance/entries/$entryId",
  // The entries list's ⋯ menu sends an operator straight into the reversal
  // dialog rather than carrying a second copy of it.
  // `tab` is the record page's open tab (#662); Overview has none.
  validateSearch: z.object({
    reverse: z.boolean().optional(),
    tab: z.enum(["receipt", "history"]).optional().catch(undefined),
  }),
  pendingComponent: RecordSkeleton,
  component: FinanceEntryDetailScreen,
});

// The Approvals page became the Money page's To approve tab (#314, #664). Old
// links, notifications and the dashboard keep landing on the same work.
const financeApprovalsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/finance/approvals",
  validateSearch: z.object({ branch: z.literal("all").optional().catch(undefined) }),
  beforeLoad: ({ search }) => {
    throw redirect({
      to: "/finance/approve",
      search: search.branch === "all" ? { branch: "all" } : {},
      replace: true,
    });
  },
});

// The More page went with #316: personal settings live in the name menu.
// Old links and bookmarks land on Home rather than on a missing page.
const moreRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/more",
  beforeLoad: () => {
    throw redirect({ to: "/" });
  },
});

const mySettingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/my-settings",
  pendingComponent: ScreenPending,
  component: MySettingsScreen,
});

const formsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/forms",
  pendingComponent: ScreenPending,
  component: FormsScreen,
});

const formRecordsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/forms/$form",
  validateSearch: z.object({ search: z.string().optional().catch(undefined) }),
  pendingComponent: SettingsListSkeleton,
  component: FormRecordsScreen,
});

// The administration pages keep their /more paths so existing links still work.
const peopleRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/more/people",
  pendingComponent: SettingsListSkeleton,
  component: PeopleScreen,
});

const peopleStaffRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/more/people/staff",
  pendingComponent: SettingsListSkeleton,
  component: PersonsScreen,
});

// People and Users were two pages; their old addresses open the tab each became.
const personsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/more/persons",
  beforeLoad: () => {
    throw redirect({ to: "/more/people/staff", replace: true });
  },
});

const usersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/more/users",
  beforeLoad: () => {
    throw redirect({ to: "/more/people/access", replace: true });
  },
});

// Suppliers are core (ADR-0016): the garages, stations and parts sellers every preset pays.
const suppliersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/more/suppliers",
  loader: (args) => startReads(args, () => LOADERS.suppliers().then((load) => load.suppliers(args))),
  pendingComponent: SettingsListSkeleton,
  component: SuppliersScreen,
});

const peopleAccessRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/more/people/access",
  pendingComponent: SettingsListSkeleton,
  component: UsersScreen,
});

/** Branches is a tab of Company settings; the old address still opens it. */
const branchesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/more/branches",
  beforeLoad: () => {
    throw redirect({ to: "/more/company", search: { tab: "branches" }, replace: true });
  },
});

const companySettingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/more/company",
  validateSearch: z.object({ tab: z.enum(["branches", "categories", "approvals"]).optional().catch(undefined) }),
  pendingComponent: ScreenPending,
  component: CompanySettingsScreen,
});

const importsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/more/import",
  validateSearch: z.object({ kind: z.enum(IMPORT_KIND_CODES).optional().catch(undefined) }),
  loader: (args) => startReads(args, () => LOADERS.imports().then((load) => load.imports(args))),
  pendingComponent: SettingsListSkeleton,
  component: ImportsScreen,
});

const importRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/more/import/$importId",
  validateSearch: z.object({ step: z.enum(IMPORT_STEPS).optional().catch(undefined) }),
  loader: (args) => startReads(args, () => LOADERS.imports().then((load) => load.oneImport(args))),
  pendingComponent: ScreenPending,
  component: ImportScreen,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  choosePinRoute,
  appRoute.addChildren([
    homeRoute.addChildren([indexRoute, dashboardTodoRoute, dashboardVehiclesRoute, dashboardBranchesRoute, myDashboardsRoute]),
    assetsRoute.addChildren([assetsOverviewRoute, assetsListRoute, assetsDocumentsRoute]),
    // Before the $assetId route, or "new", "import" and "codes" read as an asset id.
    assetsNewRoute,
    assetsImportRoute,
    assetsCodesRoute,
    assetDetailRoute.addChildren([
      vehicleNowRoute,
      vehicleMaintenanceRoute,
      vehicleMoneyRoute,
      vehicleTripsRoute,
      vehicleDocumentsRoute,
      vehicleHistoryRoute,
      vehicleDetailsRoute,
    ]),
    activitiesRoute.addChildren([activitiesOverviewRoute, activitiesListRoute, activitiesPlanningRoute]),
    // Before the $activityId route, or "record" reads as an activity id.
    activityRecordRoute,
    activityDetailRoute,
    maintenanceRoute.addChildren([maintenanceOverviewRoute, maintenanceProblemsRoute, maintenanceWorkOrdersRoute]),
    stockRoute.addChildren([stockOverviewRoute, stockPartsRoute, stockMovementsRoute, stockCountsRoute, stockOrdersRoute, stockTransfersRoute]),
    financeRoute.addChildren([
      financeOverviewRoute,
      financeRecordRoute,
      financeEntriesRoute,
      financeApproveRoute,
      financeOwedRoute,
      financeSuppliersRoute,
      financePeriodsRoute,
      financePeriodRoute,
    ]),
    financeEntryDetailRoute,
    purchaseOrderDetailRoute,
    transferOrderDetailRoute,
    financeApprovalsRoute,
    moreRoute,
    formsRoute,
    formRecordsRoute,
    mySettingsRoute,
    peopleRoute,
    peopleStaffRoute,
    peopleAccessRoute,
    personsRoute,
    suppliersRoute,
    usersRoute,
    branchesRoute,
    companySettingsRoute,
    importsRoute,
    importRoute,
  ]),
]);

// Inside the shell a slow screen shows its skeleton in the content slot, and a
// screen that cannot open shows a translated error with Retry in the same slot.
export const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPendingComponent: ScreenPending,
  defaultErrorComponent: ScreenError,
  // The Query cache decides what is fresh (lib/query-client.ts); the router
  // never keeps loader results of its own.
  defaultPreloadStaleTime: 0,
  // A pointer resting on a link, a focus, or a finger landing on it starts the
  // screen's code and data before the click (#497).
  defaultPreload: "intent",
  defaultPreloadDelay: 50,
  // A screen whose data takes longer than a second shows its page type's
  // skeleton (#498). No minimum once shown: holding a skeleton over data that
  // has arrived only delays the screen.
  defaultPendingMs: 1_000,
  defaultPendingMinMs: 0,
});

connectBackButton(router.history);

// Every navigation is a fresh chance to fetch a screen whose code failed before.
router.subscribe("onBeforeLoad", () => {
  retryFailedScreens();
});

/**
 * While someone types their PIN, fetch the shell and Home, so signing in does
 * not wait on another download over a slow network.
 */
export const AFTER_SIGN_IN = [AppShell, DashboardScreen, DashboardHome];

export function preloadAfterSignIn(): void {
  for (const screen of AFTER_SIGN_IN) void screen.preload();
  // The shell's frame and loader are not screens, but sign-in waits on them too.
  void ShellPending.preload();
  void import("./shell/shell-loader.js").catch(() => undefined);
  void LOADERS.home().catch(() => undefined);
}

/** Most-visited first, so a slow connection fetches the likely next screen before the rest. */
export const SCREENS_BY_USE = [
  DashboardTodoPage,
  ProfitByVehiclePage,
  ProfitByBranchPage,
  TrucksFrame,
  TrucksOverview,
  AssetsStub,
  VehicleWorkspaceScreen,
  NowTab,
  TripsFrame,
  TripsOverview,
  ActivitiesScreen,
  FinanceScreen,
  FinanceOverviewScreen,
  FinanceEntriesScreen,
  MaintenanceScreen,
  StockScreen,
  OrdersTab,
  TransfersTab,
  ActivityDetailScreen,
  FinanceEntryDetailScreen,
  PurchaseOrderDetailScreen,
  TransferOrderDetailScreen,
  MaintenanceTab,
  MoneyTab,
  TripsTab,
  DocumentsTab,
  HistoryTab,
  DetailsTab,
  FleetDocumentsTab,
  PlanningTab,
  FinanceRecordScreen,
  FinanceApproveScreen,
  FinanceOwedScreen,
  FinanceSuppliersScreen,
  ActivitySheetScreen,
  AssetRegisterScreen,
  ImportsScreen,
  ImportScreen,
  AssetCodesScreen,
  MySettingsScreen,
  // Opened once per new login or PIN reset, so last among what a member may meet.
  ChoosePinScreen,
  FinancePeriodsScreen,
  FinancePeriodScreen,
  MyDashboardsScreen,
  FormsScreen,
  FormRecordsScreen,
  PeopleScreen,
  PersonsScreen,
  SuppliersScreen,
  UsersScreen,
  CompanySettingsScreen,
];

/**
 * Once the first screen after sign-in has settled, fetch the other screens'
 * code one at a time, so moving around later does not wait on a download.
 * Before each one it waits while `busy` says the app is loading something of
 * its own, so on a slow connection a screen's data never queues behind code
 * for screens nobody has opened yet. The shell and Home come first: a signed-in
 * start on a deep link never ran `preloadAfterSignIn`.
 */
export async function preloadScreens(busy: () => boolean = () => false): Promise<void> {
  for (const screen of [...AFTER_SIGN_IN, ...SCREENS_BY_USE]) {
    while (busy()) await new Promise((resolve) => setTimeout(resolve, 250));
    await screen.preload();
  }
  const { parts } = await import("./modules/app-shell.js").catch(() => ({ parts: [] }));
  for (const part of parts) {
    while (busy()) await new Promise((resolve) => setTimeout(resolve, 250));
    await part.preload();
  }
  for (const loader of Object.values(LOADERS)) {
    while (busy()) await new Promise((resolve) => setTimeout(resolve, 250));
    await loader().catch(() => undefined);
  }
  // Last: a blank form is printed where there is no network, but nobody waits on it here.
  for (const paper of paperFiles()) {
    while (busy()) await new Promise((resolve) => setTimeout(resolve, 250));
    await paper().catch(() => undefined);
  }
}

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
