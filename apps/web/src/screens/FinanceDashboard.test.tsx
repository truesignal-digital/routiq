// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AssetOverview,
  ComingUpResponse,
  CompanyTheme,
  FinanceOverviewResponse,
  FinancialEntryListItem,
  FleetUsageResponse,
  IssueListItem,
  ModuleCode,
  MyDashboard,
  PlacedCard,
  Role,
  TodoResponse,
} from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { DLA, internalFleetOverview, testOverview } from "../finance/dashboard/test-overview.js";
import type { MoneyFigure } from "../finance/money-trace/useMoneyTrace.js";
import { i18n } from "../i18n/index.js";
import { applyPresetVocabulary } from "../i18n/preset-overlay.js";
import { exportedFile } from "../test/exported-file.js";
import { entryVehicleFields } from "../test-entry-fields.js";
import { actor, issueRow, OTHER_ID } from "../vehicle/test/fixtures.js";

const navigate = vi.fn();

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useSearch: () => state.search,
  useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: state.path } }),
  Link: ({
    to,
    search,
    params,
    children,
    ...props
  }: {
    to: string;
    search?: Record<string, string | undefined>;
    params?: Record<string, string>;
    children?: ReactNode;
  }) => {
    const path = to.replace(/\$(\w+)/g, (_match, name: string) => params?.[name] ?? "");
    const query = new URLSearchParams(
      Object.entries(search ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ).toString();
    return (
      <a href={query === "" ? path : `${path}?${query}`} {...props}>
        {children}
      </a>
    );
  },
}));

const state = vi.hoisted(() => ({
  path: "/",
  search: {} as { range?: string; dashboard?: string },
  overview: undefined as FinanceOverviewResponse | undefined,
  overviewFailed: false,
  branchId: undefined as string | undefined,
  mobile: false,
  todo: undefined as TodoResponse | undefined,
  comingUp: undefined as ComingUpResponse | undefined,
  fleet: undefined as AssetOverview | undefined,
  usage: undefined as FleetUsageResponse | undefined,
  /** Null is the default for the role. */
  layout: null as PlacedCard[] | null,
  mine: [] as MyDashboard[],
  entries: [] as FinancialEntryListItem[],
  /** The same entries unless a test tells the two apart. */
  missing: null as FinancialEntryListItem[] | null,
  /** Undefined while it is read. */
  refused: [] as FinancialEntryListItem[] | undefined,
  asked: [] as Record<string, unknown>[],
  /** Undefined while it is read. */
  problems: [] as IssueListItem[] | undefined,
  problemsAsked: [] as Record<string, unknown>[],
}));

vi.mock("../maintenance/useMaintenance.js", () => ({
  useIssues: (params: Record<string, unknown>, options: { enabled: boolean }) => {
    if (options.enabled) state.problemsAsked.push(params);
    const data = !options.enabled || state.problems === undefined ? undefined : { pages: [{ items: state.problems, nextCursor: null }] };
    return { data, isError: false, refetch: vi.fn() };
  },
}));

vi.mock("../overview/useMoneyOverview.js", () => ({
  useMoneyOverview: () => ({
    data: state.overviewFailed ? undefined : state.overview,
    isPending: false,
    isError: state.overviewFailed,
    refetch: vi.fn(),
  }),
}));
vi.mock("../assets/useAssetOverview.js", () => ({
  useAssetOverview: (enabled = true) => ({ data: enabled ? state.fleet : undefined, isPending: false }),
}));
vi.mock("../overview/useFleetUsage.js", () => ({
  useFleetUsage: () => ({ data: state.usage, isError: false, refetch: vi.fn() }),
}));
/** Saving has its own tests (`dashboard/MyDashboard.test.tsx`); here only what the page shows matters. */
vi.mock("../dashboard/useDashboardLayout.js", () => ({
  useDashboardLayout: () => ({ cards: state.layout, editable: true, pending: false, failed: false, unsaved: undefined }),
}));
vi.mock("../dashboard/useFleetAttention.js", () => ({
  useTodo: () => ({ data: state.todo, isError: false, refetch: vi.fn() }),
  useComingUp: () => ({ data: state.comingUp, isError: false, refetch: vi.fn() }),
}));
vi.mock("../dashboard/useMyDashboards.js", () => ({
  useMyDashboards: () => ({ data: { dashboards: state.mine }, isError: false }),
}));
vi.mock("../finance/useEntries.js", () => ({
  useEntries: (params: Record<string, unknown>) => {
    state.asked.push(params);
    const entries = params.refused === "OPEN" ? state.refused : params.evidence === "MISSING" ? (state.missing ?? state.entries) : state.entries;
    const data = entries === undefined ? undefined : { pages: [{ entries, nextCursor: null }] };
    return { data, isError: false, refetch: vi.fn() };
  },
}));
vi.mock("../activities/useActivities.js", () => ({
  useActivities: () => ({ data: { pages: [{ items: [], nextCursor: null }] }, isError: false, refetch: vi.fn() }),
}));
vi.mock("../action/ActionList.js", () => ({ ActionList: () => <section data-slot="action-list" /> }));
vi.mock("../shell/branch-context.js", () => ({ useAmbientBranchId: () => state.branchId }));
vi.mock("../hooks/use-mobile", () => ({ useIsMobile: () => state.mobile }));
/** The trace has its own tests; here only the figure each row opens matters. */
vi.mock("../finance/money-trace/TraceLink.js", () => ({
  TraceLink: ({ figure, children }: { figure: MoneyFigure; children?: ReactNode }) => (
    <button type="button" data-figure={JSON.stringify(figure)}>
      {children ?? "See how we got this"}
    </button>
  ),
}));

vi.mock("../finance/money-trace/MoneyTrace.js", () => ({
  MoneyTrace: ({ figure, name }: { figure: MoneyFigure; name?: string }) => (
    <div role="dialog" aria-label={name} data-figure={JSON.stringify(figure)} />
  ),
}));

const { DashboardHome, DashboardTodoPage, MoneyOverviewBlocks, ProfitByBranchPage, ProfitByVehiclePage } =
  await import("./FinanceDashboard.js");

const FLEET: AssetOverview = {
  total: 12,
  canDrive: 8,
  grounded: { count: 4, first: null },
  idle: null,
  notice: testOverview().notice,
};

const USAGE = {
  km: {
    period: { knownKm: 12_400, knownVehicles: 9, vehicles: 12 },
    comparison: { knownKm: 11_000, knownVehicles: 12, vehicles: 12 },
  },
  money: { currency: "XAF", period: { costPerKmMinor: 620 }, comparison: { costPerKmMinor: 655 } },
} as unknown as FleetUsageResponse;

const SCOPE = { ambientBranch: "IGNORED" as const, branchIds: "ALL" as const };

const document_ = (index: number): TodoResponse["rows"][number] => ({
  code: "DOCUMENT_EXPIRING",
  severity: "WARNING",
  link: { kind: "document", id: `00000000-0000-4000-8000-00000000000${index}`, number: null },
  asset: { id: "bbbbbbbb-0000-4000-8000-000000000005", assetCode: `VH10${index}` },
  branchId: DLA,
  since: "2026-10-01T00:00:00.000Z",
  params: { documentTypeLabelEn: "Insurance", documentTypeLabelFr: "Assurance", expiresAt: "2026-10-15", daysLeft: 6 },
});

const RECEIPTS: TodoResponse["rows"][number] = {
  code: "ENTRIES_EVIDENCE_MISSING",
  severity: "INFO",
  link: { kind: "entries_evidence_missing", id: null, number: null },
  asset: null,
  branchId: null,
  since: "2026-10-02",
  params: { count: 4, amountMinor: 210_000, currency: "XAF" },
};

const todo = (rows: TodoResponse["rows"]): TodoResponse => ({
  businessDate: "2026-10-09",
  scope: SCOPE,
  totalCount: rows.length,
  rows,
});

const COMING_UP: ComingUpResponse = {
  businessDate: "2026-10-09",
  windowDays: 14,
  scope: SCOPE,
  totalCount: 1,
  notCounted: [],
  rows: [
    {
      code: "DOCUMENT_DUE",
      link: { kind: "document", id: "cccccccc-0000-4000-8000-000000000001", number: null },
      asset: { id: "bbbbbbbb-0000-4000-8000-000000000005", assetCode: "VH005" },
      branchId: DLA,
      dueDate: "2026-10-15",
      params: { documentTypeLabelEn: "Roadworthiness test", documentTypeLabelFr: "Visite technique", daysLeft: 6 },
    },
  ],
};

const entry = (index: number, overrides: Partial<FinancialEntryListItem> = {}): FinancialEntryListItem => ({
  id: `11111111-1111-4111-8111-11111111111${index}`,
  entryNumber: `DLA-2026-0000${index}`,
  direction: "EXPENSE",
  status: "POSTED",
  category: { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel", layer: null },
  amountMinor: 45_000,
  currency: "XAF",
  economicDate: "2026-10-08",
  postingPeriodCode: "2026-10",
  isLatePosting: false,
  branchId: DLA,
  counterpartyName: "Total Akwa",
  supplierId: null,
  paymentMethod: "CASH",
  estimateStatus: "ACTUAL",
  postedAt: "2026-10-08T10:00:00Z",
  rowVersion: 1,
  reversesEntryId: null,
  cancelledBy: null,
  cancels: null,
  ...entryVehicleFields,
  assetCodes: ["VH003"],
  ...overrides,
});

const ALL: ModuleCode[] = ["CORE", "ASSETS", "ACTIVITIES", "FINANCE"];

function renderAs(role: Role, page: ReactNode, enabledModules: ModuleCode[] = ALL, companyTheme: CompanyTheme | null = "ROUTIQ") {
  const me: MeContext = {
    workspaceId: "33333333-3333-4333-8333-333333333333",
    principalId: "44444444-4444-4444-8444-444444444444",
    principalType: "HUMAN",
    membershipId: "55555555-5555-4555-8555-555555555555",
    displayName: "Sali Ahmadou",
    workspaceName: "Transports Ngwa",
    role,
    branchScope: "ALL",
    enabledModules,
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
    ...(companyTheme !== null && { companyTheme }),
  };
  return render(<MeCtx.Provider value={me}>{page}</MeCtx.Provider>);
}

const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot='${name}']`);
const card = (name: string): HTMLElement => {
  const found = slot(name);
  if (found === null) throw new Error(`no ${name}`);
  return found;
};
const text = (element: Element | null | undefined) => element?.textContent?.replace(/\s/g, " ") ?? "";
const figureOf = (element: Element | null | undefined) =>
  JSON.parse(element?.querySelector("[data-figure]")?.getAttribute("data-figure") ?? "null") as MoneyFigure | null;
/** The amount at the end of a row, signed: a loss is written in words, not with a minus. */
const amount = (row: Element) => {
  const value = text(row.querySelector(".tabular-nums"));
  return (/Loss|[−-]/.test(value) ? -1 : 1) * Number(value.replace(/\D/g, ""));
};
/** The page's blocks in reading order. */
const blocks = () =>
  [...document.querySelectorAll("[data-slot^='money-'], [data-slot^='my-'], [data-slot='dashboard-coming-up'], [data-slot='action-list']")]
    .filter((element) => element.matches("[data-slot='action-list'], [data-slot='card'], .bg-card"))
    .map((element) => element.getAttribute("data-slot"));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  navigate.mockClear();
  Object.assign(state, {
    path: "/",
    search: {},
    overview: testOverview(),
    overviewFailed: false,
    branchId: undefined,
    mobile: false,
    todo: todo([1, 2, 3, 4, 5, 6, 7].map(document_)),
    comingUp: COMING_UP,
    fleet: FLEET,
    usage: USAGE,
    layout: null,
    mine: [],
    entries: [entry(1)],
    missing: null,
    refused: [],
    asked: [],
    problems: [],
    problemsAsked: [],
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The order below is the one a phone reads; one test asks for a computer. */
const screenIs = (size: "wide" | "narrow") =>
  vi.stubGlobal("matchMedia", () => ({
    matches: size === "wide",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
beforeEach(() => screenIs("narrow"));

describe("a company that never chose a theme", () => {
  it.each(["DIRECTOR", "ADMIN"] as const)("does not ask %s on the Dashboard", (role) => {
    renderAs(role, <DashboardHome />, ALL, null);
    expect(card("dashboard-board")).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "Ocean" })).toBeNull();
  });
});

describe("first page of a director and an administrator", () => {
  it.each(["DIRECTOR", "ADMIN"] as const)("shows %s the result, what waits, where the money went, the vehicles, the months", (role) => {
    renderAs(role, <DashboardHome />);
    // role-config: a director also gets what tells one branch from another.
    expect(blocks()).toEqual(
      role === "DIRECTOR"
        ? ["money-result", "money-todo", "money-fleet", "money-categories", "money-vehicles", "money-months", "money-branches"]
        : ["money-result", "money-todo", "money-fleet", "money-categories", "money-vehicles", "money-months"],
    );
    expect(screen.queryByRole("link", { name: "My dashboards" })).toBeNull();
  });

  it("says the profit, what makes it, one comparison, and how to see where it comes from", () => {
    renderAs("DIRECTOR", <DashboardHome />);
    const result = card("money-result");
    expect(text(slot("money-result-amount"))).toBe("1 870 000 FCFA");
    expect(text(result)).toContain("Revenue 9 560 000 FCFA − Expenses 7 690 000 FCFA");
    expect(text(result)).toContain("Profit 1 970 000 FCFA");
    expect(figureOf(result)).toEqual({ of: "PROFIT", from: "2026-10-01", to: "2026-10-09" });
  });

  it("calls a loss a loss, without a minus sign", () => {
    const base = testOverview();
    state.overview = testOverview({ period: { ...base.period, revenueMinor: 7_000_000, profitMinor: -690_000 } });
    renderAs("DIRECTOR", <DashboardHome />);
    expect(text(card("money-result"))).toContain("Loss");
    expect(text(slot("money-result-amount"))).toBe("690 000 FCFA");
    expect(slot("money-result-amount")?.className).toContain("text-destructive");
  });

  it.each(["NOT_ENOUGH_DATA", "FIRST_MONTH"] as const)("compares with nothing when the books do not reach back (%s)", (template) => {
    state.overview = testOverview({ summary: { ...testOverview().summary, template } });
    renderAs("DIRECTOR", <DashboardHome />);
    expect(text(card("money-result"))).not.toContain("1 970 000");
  });

  it("deals the blocks into two columns of their own on a computer, and keeps one order on a phone", () => {
    screenIs("wide");
    renderAs("DIRECTOR", <DashboardHome />);
    const columns = [...document.querySelectorAll("[data-slot='column']")].map((column) =>
      [...column.querySelectorAll("[data-card]")].map((child) => child.getAttribute("data-card")),
    );
    expect(columns).toEqual([
      ["result", "spending", "months"],
      ["todo", "fleet", "trucks", "branches"],
    ]);
    cleanup();
    screenIs("narrow");
    renderAs("DIRECTOR", <DashboardHome />);
    expect(document.querySelectorAll("[data-slot='column']")).toHaveLength(1);
    expect(blocks().slice(0, 4)).toEqual(["money-result", "money-todo", "money-fleet", "money-categories"]);
  });

  it.each([
    ["a director's Dashboard", "DIRECTOR", () => <DashboardHome />],
    ["the accountant's Dashboard", "FINANCE", () => <DashboardHome />],
    ["the accountant's Money page", "FINANCE", () => <MoneyOverviewBlocks />],
  ] as const)("says what still waits for approval under the result on %s", (_page, role, page) => {
    renderAs(role, page());
    expect(text(card("money-left-out"))).toContain("To approve in this period, not counted yet: 1 140 000 FCFA of expenses.");
    expect(text(card("money-left-out"))).toContain("Taxes and loans not included.");
  });

  it("says what the result leaves out, the waiting amount opening its own rows for the period", () => {
    renderAs("DIRECTOR", <MoneyOverviewBlocks />);
    const leftOut = within(card("money-left-out"));
    const href = (name: RegExp) => leftOut.getByRole("link", { name }).getAttribute("href");
    expect(href(/To approve in this period, not counted yet: 1.140.000.FCFA of expenses\./)).toBe(
      "/finance/entries?status=SUBMITTED&economicFrom=2026-10-01&economicTo=2026-10-09",
    );
    // One count of missing receipts on the page: To do's, over every month.
    expect(text(card("money-result"))).not.toMatch(/receipt/i);
    expect(text(card("money-left-out"))).toContain("Taxes and loans not included.");
    expect(text(card("money-left-out"))).toContain("5 activities still open.");
  });

  it("shows no figure for a period with nothing counted", () => {
    state.overview = testOverview({ counted: { ...testOverview().counted, postedEntries: 0 } });
    renderAs("DIRECTOR", <DashboardHome />);
    expect(text(card("money-result"))).toContain("Nothing counted in this period.");
    expect(slot("money-result-amount")).toBeNull();
    // Nothing to qualify, so the card keeps only what waits.
    expect(text(card("money-result"))).not.toMatch(/Taxes and loans|still open/);
    expect(text(card("money-left-out"))).toContain("To approve in this period");
  });

  it("says what is coming in and what is going out, never one sum of both", () => {
    const base = testOverview();
    const waiting = (revenueMinor: number, expenseMinor: number) => ({
      ...base.notCounted,
      waitingApproval: { count: 3, amountMinor: revenueMinor + expenseMinor, revenueMinor, expenseMinor },
    });
    state.overview = testOverview({ notCounted: waiting(1_800_000, 450_000) });
    const { unmount } = renderAs("DIRECTOR", <MoneyOverviewBlocks />);
    expect(text(card("money-left-out"))).toContain("1 800 000 FCFA");
    expect(text(card("money-left-out"))).toContain("450 000 FCFA");
    expect(text(card("money-left-out"))).not.toContain("2 250 000");
    unmount();

    state.overview = testOverview({ notCounted: waiting(1_800_000, 0) });
    renderAs("DIRECTOR", <MoneyOverviewBlocks />);
    expect(text(card("money-left-out"))).toMatch(/revenue/i);
    expect(text(card("money-left-out"))).not.toMatch(/expense/i);
  });

  it("offers last month's result from an empty month, on its own link, and never changes the period itself", () => {
    const base = testOverview();
    const empty = { ...base.counted, postedEntries: 0 };
    const series = base.series.map((month, index) =>
      index === 11 ? { ...month, revenueMinor: 0, expenseMinor: 85_000, profitMinor: -85_000 } : month,
    );
    state.overview = testOverview({ counted: empty, series });
    renderAs("DIRECTOR", <DashboardHome />);
    const link = within(card("money-result")).getByRole("link", { name: /^Last month/ });
    expect(text(link)).toBe("Last month: Loss 85 000 FCFA");
    expect(link.getAttribute("href")).toBe("/?range=last-month");
    expect(navigate).not.toHaveBeenCalled();
    cleanup();

    // Last month is empty too, or the page already shows another period: nothing to offer.
    state.overview = testOverview({
      counted: empty,
      series: series.map((month) => ({ ...month, revenueMinor: 0, expenseMinor: 0, profitMinor: 0 })),
    });
    renderAs("DIRECTOR", <DashboardHome />);
    expect(slot("money-last-month")).toBeNull();
    cleanup();
    state.overview = testOverview({ counted: empty, series, range: "LAST_MONTH" });
    renderAs("DIRECTOR", <DashboardHome />);
    expect(slot("money-last-month")).toBeNull();
  });

  it("lists five things to do on a computer and three on a phone, then all of them", () => {
    screenIs("wide");
    renderAs("DIRECTOR", <DashboardHome />);
    expect(within(card("money-todo")).getAllByRole("listitem")).toHaveLength(5);
    expect(within(card("money-todo")).getByRole("link", { name: "See all 7" }).getAttribute("href")).toBe("/to-do");
    cleanup();
    screenIs("narrow");
    renderAs("DIRECTOR", <DashboardHome />);
    expect(within(card("money-todo")).getAllByRole("listitem")).toHaveLength(3);
  });

  it("lists categories and the rest so that they add up to the expenses, each opening its own sum", () => {
    const base = testOverview();
    state.overview = testOverview({
      topExpenses: { categories: base.topExpenses.categories.slice(0, 3), rest: { categoryCount: 2, expenseMinor: 1_040_000 } },
    });
    renderAs("DIRECTOR", <DashboardHome />);
    const rows = within(card("money-categories")).getAllByRole("listitem");
    expect(rows.map((row) => amount(row)).reduce((sum, value) => sum + value, 0)).toBe(7_690_000);
    expect(figureOf(rows[0])).toEqual({ of: "EXPENSE", from: "2026-10-01", to: "2026-10-09", category: "FUEL" });
    expect(text(rows[3])).toContain("Everything else");
    expect(figureOf(rows[3])?.exceptCategories).toEqual(["FUEL", "OTHER", "REPAIRS"]);
  });

  it("lists vehicles at a loss first, and with company costs they add up to the profit above", () => {
    state.layout = [{ card: "trucks", side: "LEFT" }];
    renderAs("ADMIN", <DashboardHome />);
    const vehicles = within(card("money-vehicles"));
    // With no Fleet card on the page, this one says how many can drive.
    expect(vehicles.getByRole("link", { name: "8 of 12 can drive" }).getAttribute("href")).toBe("/assets");
    const rows = vehicles.getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector(".truncate")?.textContent)).toEqual([
      "VH003",
      "VH001",
      "VH002",
      "Company costs",
      "Profit",
    ]);
    expect(text(rows[0])).toContain("Loss 420 000 FCFA");
    expect(text(rows[3])).toContain("−640 000 FCFA");
    // The rows as a person reads them, signs included, add up to the last one.
    const amounts = rows.map(amount);
    expect(amounts).toEqual([-420_000, 1_500_000, 1_430_000, -640_000, 1_870_000]);
    expect(amounts.slice(0, -1).reduce((sum, value) => sum + value, 0)).toBe(amounts.at(-1));
    expect(figureOf(rows[3])).toMatchObject({ of: "EXPENSE", assetId: "NONE" });
  });

  it("says an empty period is empty", () => {
    const base = testOverview();
    state.overview = testOverview({
      counted: { ...base.counted, postedEntries: 0 },
      topExpenses: { categories: [], rest: null },
    });
    state.layout = [{ card: "spending", side: "LEFT" }, { card: "trucks", side: "RIGHT" }];
    renderAs("ADMIN", <DashboardHome />);
    expect(text(card("money-categories"))).toContain("No expense counted in this period.");
    expect(within(card("money-categories")).queryAllByRole("listitem")).toHaveLength(0);
    expect(within(card("money-vehicles")).queryAllByRole("listitem")).toHaveLength(0);
    expect(within(card("money-vehicles")).getByRole("link", { name: "8 of 12 can drive" })).toBeTruthy();
  });

  it("names goods the store received without an invoice under the expenses, outside their sum", () => {
    const none = { periodMinor: 0, comparisonMinor: 0 };
    state.overview = testOverview({
      stockMoves: { partsOnVehicles: none, countDifferences: none, receivedNotInvoiced: { periodMinor: 100_000, comparisonMinor: 0 } },
    });
    renderAs("DIRECTOR", <DashboardHome />);
    const spending = card("money-categories");
    expect(within(spending).getAllByRole("listitem").map(amount).reduce((sum, value) => sum + value, 0)).toBe(7_690_000);
    expect(text(spending)).toContain(
      "Received at the store with no invoice yet: 100 000 FCFA. Not counted as an expense.",
    );
  });

  it("explains parts from the store in a sentence, in place of a total the trucks would not add up to", () => {
    const base = testOverview();
    const profit = base.companyProfit!;
    state.overview = testOverview({
      companyProfit: { ...profit, period: { ...profit.period, partsFromStoreMinor: 150_000 } },
    });
    renderAs("DIRECTOR", <DashboardHome />);
    const vehicles = card("money-vehicles");
    expect(within(vehicles).getAllByRole("listitem").map((row) => row.querySelector(".truncate")?.textContent).at(-1)).toBe(
      "Company costs",
    );
    expect(text(vehicles)).toContain(
      "Includes 150 000 FCFA of parts from the store. The company counts them when the store buys them.",
    );
  });

  it("leaves the vehicles out when that module is off", () => {
    renderAs("DIRECTOR", <DashboardHome />, ["CORE", "FINANCE"]);
    expect(slot("money-vehicles")).toBeNull();
  });

  it("draws finished months only from the first one with entries, each opening its own sum", () => {
    const base = testOverview();
    state.overview = testOverview({
      series: base.series.map((month, index) => (index < 10 ? { ...month, revenueMinor: 0, expenseMinor: 0 } : month)),
    });
    renderAs("DIRECTOR", <DashboardHome />);
    const months = within(card("money-months")).getAllByRole("listitem");
    expect(months).toHaveLength(2);
    expect(figureOf(months[1])).toEqual({ of: "PROFIT", from: "2026-09-01", to: "2026-09-30" });
    // It names those two months, not the twelve asked for.
    expect(text(card("money-months").querySelector("[data-slot='card-description']"))).toBe("August – September 2026");
  });

  it("says Loss under a losing month instead of a minus sign", () => {
    const base = testOverview();
    state.overview = testOverview({
      series: base.series.map((month) => ({ ...month, revenueMinor: 0, expenseMinor: 85_000, profitMinor: -85_000 })),
    });
    renderAs("DIRECTOR", <DashboardHome />);
    const [month] = within(card("money-months")).getAllByRole("listitem");
    expect(text(month)).toMatch(/Loss85K$/);
    expect(text(month)).not.toMatch(/[-−]/);
  });

  it("gives a company with no revenue its expenses and never the word profit", () => {
    state.overview = internalFleetOverview();
    renderAs("DIRECTOR", <DashboardHome />);
    expect(text(slot("money-result-amount"))).toBe("7 690 000 FCFA");
    expect(text(card("money-result"))).toContain("Vehicles 7 050 000 FCFA + Company costs 640 000 FCFA");
    const amounts = within(card("money-vehicles")).getAllByRole("listitem").map(amount);
    expect(amounts.slice(0, -1).reduce((sum, value) => sum + value, 0)).toBe(7_690_000);
    expect(document.body.textContent).not.toMatch(/profit|loss/i);
  });

  it("offers three periods and keeps the rest of the address when one is chosen", async () => {
    state.search = { dashboard: "0b7c1a52-3f0e-4c3a-9a51-6f5b1d1c2e3f" };
    renderAs("DIRECTOR", <DashboardHome />);
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "This month",
      "Last month",
      "12 months",
    ]);
    await userEvent.click(screen.getByRole("tab", { name: "12 months" }));
    const call = navigate.mock.lastCall?.[0] as { to: string; search: (previous: object) => object };
    expect(call.to).toBe("/");
    expect(call.search(state.search)).toEqual({ ...state.search, range: "12-months" });
  });

  it("says once that the figures could not be read, and keeps what waits", () => {
    state.overviewFailed = true;
    renderAs("DIRECTOR", <DashboardHome />);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(blocks()).toEqual(["money-todo", "money-fleet"]);
  });
});

describe("the cards a person can add", () => {
  const only = (...cards: PlacedCard["card"][]) => {
    state.layout = cards.map((name) => ({ card: name, side: "LEFT" }));
  };

  const EVERY = ["result", "todo", "spending", "trucks", "months", "latest", "why", "branches", "comingUp", "fleet"] as const;

  it.each([
    ["fr", "profit", undefined],
    ["fr", "costs", "TRUCKING"],
    ["en", "profit", "TRUCKING"],
    ["en", "costs", undefined],
  ] as const)("heads every card with the name Customize gives it (%s, %s, %s)", async (language, mode, preset) => {
    await i18n.changeLanguage(language);
    applyPresetVocabulary(i18n, preset);
    try {
      state.overview = mode === "costs" ? internalFleetOverview() : testOverview();
      only(...EVERY);
      renderAs("DIRECTOR", <DashboardHome />);
      const named = EVERY.map((name) => [name, i18n.t(`dashboard.cards.${name}.title`)]);
      const headed = EVERY.map((name) => [
        name,
        text(document.querySelector(`[data-card='${name}']`)?.querySelector("h2")),
      ]);
      expect(headed).toEqual(named);
    } finally {
      applyPresetVocabulary(i18n, undefined);
    }
  });

  it("puts the dates each card counts under its name", () => {
    only("result", "months");
    renderAs("DIRECTOR", <DashboardHome />);
    const dates = (name: string) => text(card(name).querySelector("[data-slot='card-description']"));
    expect(dates("money-result")).toBe("1–9 October");
    expect(dates("money-months")).toBe("October 2025 – September 2026");
  });

  it("shows each category's share of the expenses and what it was before", () => {
    const base = testOverview();
    renderAs("DIRECTOR", <DashboardHome />);
    const spending = within(card("money-categories"));
    expect(text(card("money-categories"))).toContain("Total 7 690 000 FCFA");
    const rows = spending.getAllByRole("listitem");
    const amounts = rows.map(amount);
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
    const fuel = base.changes.find((change) => change.category?.code === "FUEL")!;
    expect(text(rows[0])).toContain("39%");
    expect(text(rows[0])).toContain(`${fuel.changeMinor > 0 ? "more" : "less"}`);
    cleanup();
    // The books do not reach back that far: nothing is called more or less.
    state.overview = testOverview({ summary: { ...base.summary, template: "FIRST_MONTH" } });
    renderAs("DIRECTOR", <DashboardHome />);
    expect(text(card("money-categories"))).not.toMatch(/more|less|compared/);
  });

  it("goes from the earlier profit to this one, one change a line, and the lines add up", () => {
    only("why");
    renderAs("DIRECTOR", <DashboardHome />);
    const rows = within(card("money-why")).getAllByRole("listitem");
    const signed = (row: Element) => {
      const value = text(row.querySelector(".tabular-nums"));
      return (/[−-]/.test(value) ? -1 : 1) * Number(value.replace(/\D/g, ""));
    };
    const [before, ...rest] = rows.map(signed);
    const after = rest.pop();
    expect(before! + rest.reduce((sum, value) => sum + value, 0)).toBe(after);
    expect(after).toBe(1_870_000);
    expect(figureOf(rows[1])).toMatchObject({ from: "2026-10-01", to: "2026-10-09" });
    cleanup();
    state.overview = testOverview({ summary: { ...testOverview().summary, template: "NOT_ENOUGH_DATA" } });
    renderAs("DIRECTOR", <DashboardHome />);
    expect(within(card("money-why")).queryAllByRole("listitem")).toHaveLength(0);
  });

  it("says how much of the fleet can drive, how far it went and what a km costs", () => {
    renderAs("DIRECTOR", <DashboardHome />);
    const fleet = text(card("money-fleet"));
    expect(fleet).toContain("8 of 12");
    expect(fleet).toMatch(/12.400 km/);
    // A distance some trucks did not give is not compared as if they had.
    expect(fleet).toContain("Km known for 9 of 12");
    expect(fleet).toMatch(/620 FCFA/);
    // The same count is not on the vehicles card as well.
    expect(text(card("money-vehicles"))).not.toContain("can drive");
    cleanup();
    state.usage = { km: { period: { knownKm: 0, knownVehicles: 0, vehicles: 12 }, comparison: { knownKm: 0, knownVehicles: 0, vehicles: 12 } }, money: { currency: "XAF", period: { costPerKmMinor: null }, comparison: { costPerKmMinor: null } } } as unknown as FleetUsageResponse;
    renderAs("DIRECTOR", <DashboardHome />);
    expect(within(card("money-fleet")).getAllByText("Not known yet")).toHaveLength(2);
  });

  it("lists the branches best first, each opening its vehicles, and the page with the rest", () => {
    state.search = { range: "12-months" };
    renderAs("DIRECTOR", <DashboardHome />);
    const branches = within(card("money-branches"));
    const amounts = branches.getAllByRole("listitem").map(amount);
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
    expect(figureOf(branches.getAllByRole("listitem")[0])).toMatchObject({ of: "PROFIT", by: "VEHICLE", from: "2026-10-01" });
    expect(branches.getByRole("link", { name: "See all" }).getAttribute("href")).toBe("/profit-by-branch?range=12-months");
  });

  it("keeps a branch without vehicles off the card, and lists it on the page behind it", () => {
    const base = testOverview().branches ?? [];
    const empty = { branchId: "cccccccc-0000-4000-8000-00000000000c", code: "KRI", name: "Kribi", vehicleCount: 0, hasEntries: false, revenueMinor: 0, expenseMinor: 0, vehicleProfitMinor: 0 };
    state.overview = testOverview({ branches: [...base, empty] });
    renderAs("DIRECTOR", <DashboardHome />);
    expect(text(card("money-branches"))).not.toContain("Kribi");
    expect(within(card("money-branches")).getAllByRole("listitem")).toHaveLength(base.length);
    cleanup();

    // Vehicles in one branch only: no card to compare them, still the page and its tab.
    state.overview = testOverview({ branches: [base[0]!, empty] });
    renderAs("DIRECTOR", <DashboardHome />);
    expect(slot("money-branches")).toBeNull();
    cleanup();
    screenIs("wide");
    renderAs("DIRECTOR", <ProfitByBranchPage />);
    expect(screen.getByRole("tab", { name: "By branch" })).toBeTruthy();
    const rows = [...document.querySelectorAll("tbody tr")].map((row) => row.querySelector("td")?.textContent);
    expect([...rows].sort()).toEqual(["Douala", "Kribi"]);
  });

  it.each(["narrow", "wide"] as const)("says a vehicle or a branch has no entries, not a profit of 0 (%s)", (size) => {
    screenIs(size);
    state.mobile = size === "narrow";
    const base = testOverview();
    const nothing = { hasEntries: false, revenueMinor: 0, expenseMinor: 0 };
    state.overview = testOverview({
      vehicles: base.vehicles!.map((row, index) => (index === 0 ? { ...row, ...nothing, profitMinor: 0 } : row)),
      branches: base.branches!.map((row, index) => (index === 0 ? { ...row, ...nothing, vehicleProfitMinor: 0 } : row)),
    });
    for (const page of [<DashboardHome key="home" />, <ProfitByVehiclePage key="vehicle" />, <ProfitByBranchPage key="branch" />]) {
      renderAs("DIRECTOR", page);
      const shown = page.key === "home" ? text(card("money-branches")) : text(document.body);
      expect(shown).toContain("Nothing counted yet");
      expect(shown).not.toMatch(/(^|[^\d\s\u00a0\u202f])[\s\u00a0\u202f]*0[\s\u00a0\u202f]FCFA/);
      cleanup();
    }
  });

  it("gives vehicles without entries no profit together either", () => {
    const base = testOverview();
    state.overview = testOverview({
      vehicles: base.vehicles!.map((row) => ({ ...row, hasEntries: false, revenueMinor: 0, expenseMinor: 0, profitMinor: 0 })),
    });
    renderAs("DIRECTOR", <ProfitByVehiclePage />);
    expect(text(document.querySelector("[data-line='vehicles'] dd"))).toBe("Nothing counted yet");
  });

  it("says nothing was counted in place of a zero for each branch", () => {
    const counted = { ...testOverview().counted, postedEntries: 0 };
    state.overview = testOverview({ counted });
    renderAs("DIRECTOR", <DashboardHome />);
    expect(within(card("money-branches")).getByText("Nothing counted in this period.")).toBeDefined();
    expect(within(card("money-branches")).queryByRole("listitem")).toBeNull();
  });

  it("leaves out a card someone chose before and may no longer read", () => {
    only("fleet", "trucks", "result");
    renderAs("DIRECTOR", <DashboardHome />, ["CORE", "FINANCE"]);
    expect(blocks()).toEqual(["money-result"]);
  });
});

describe("first page of the other roles", () => {
  it("puts what waits first for Finance, then the result, the last expenses and where the money went", () => {
    renderAs("FINANCE", <DashboardHome />);
    expect(blocks()).toEqual(["money-todo", "money-result", "money-latest", "money-categories"]);
  });

  it("gives a cashier what waits to be paid, what they can start, their missing receipts and their entries, and asks for no company figure", () => {
    state.missing = [];
    renderAs("CASHIER", <DashboardHome />);
    expect(blocks()).toEqual(["money-todo", "action-list", "my-missing-receipts", "my-entries"]);
    expect(new Set(state.asked.map((params) => JSON.stringify(params)))).toEqual(
      new Set(
        [{ recordedBy: "ME", refused: "OPEN" }, { recordedBy: "ME", evidence: "MISSING" }, { recordedBy: "ME" }].map((params) =>
          JSON.stringify(params),
        ),
      ),
    );
    // Their own entries always say where each one stands.
    expect(text(card("my-entries"))).toContain("Counted");
    expect(text(card("my-missing-receipts"))).not.toContain("Counted");
  });

  it("opens the cash desk's page on the money somebody waits for, and nobody else's (#891)", () => {
    const give: TodoResponse["rows"][number] = {
      code: "MONEY_TO_GIVE",
      severity: "INFO",
      asset: null,
      link: { kind: "expense_settlement", id: "0b7c1a52-3f0e-4c3a-9a51-6f5b1d1c2e40", number: null },
      branchId: DLA,
      since: "2026-10-08T10:00:00Z",
      params: { paidTo: "Hervé Mbarga", amountMinor: 35_000, currency: "XAF", days: 1 },
    };
    state.todo = todo([RECEIPTS, give]);
    renderAs("CASHIER", <DashboardHome />);
    expect(blocks()[0]).toBe("money-todo");
    const rows = within(card("money-todo")).getAllByRole("listitem");
    expect(rows.map(text)).toEqual([expect.stringContaining("Give 35 000 FCFA to Hervé Mbarga")]);
    cleanup();
    renderAs("DRIVER", <DashboardHome />);
    expect(slot("money-todo")).toBeNull();
  });

  it("names an entry once: what misses its receipt or was refused is left out of the other entries", () => {
    state.refused = [entry(1, { status: "REJECTED" })];
    state.missing = [entry(2)];
    state.entries = [entry(1, { status: "REJECTED" }), entry(2), entry(3), entry(4), entry(5), entry(6)];
    renderAs("DRIVER", <DashboardHome />);
    const others = card("my-entries");
    expect(within(others).getByRole("heading").textContent).toBe("My other entries");
    const rows = within(others).getAllByRole("listitem").map((row) => within(row).getByRole("link").getAttribute("href"));
    expect(rows).toEqual([3, 4, 5].map((index) => `/finance/entries/${entry(index).id}`));
    expect(within(others).getByRole("link", { name: "See all" })).toBeTruthy();
    cleanup();

    state.entries = [entry(1, { status: "REJECTED" }), entry(2)];
    renderAs("DRIVER", <DashboardHome />);
    expect(slot("my-entries")).toBeNull();
  });

  describe("the problems a driver reported", () => {
    const WITH_MAINTENANCE: ModuleCode[] = [...ALL, "MAINTENANCE"];
    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const reported = (index: number, overrides: Partial<IssueListItem> = {}) =>
      issueRow({ id: `22222222-2222-4222-8222-22222222222${index}`, description: `Problem ${index}`, offRoad: null, ...overrides });

    it("say what became of each, in the driver's words, before the trips", () => {
      const closed = { status: "RESOLVED" as const, resolvedAt: daysAgo(1), takenBy: actor(OTHER_ID, "Boris") };
      const repair = { id: "33333333-3333-4333-8333-333333333333", number: 4, status: "COMPLETED" as const, sentBack: false };
      state.missing = [];
      state.problems = [
        reported(1),
        reported(2, { takenBy: actor(OTHER_ID, "Hervé") }),
        reported(3, { ...closed, workOrders: [{ ...repair, completedBy: actor(OTHER_ID, "Hervé") }] }),
        reported(4, { status: "DISMISSED", dismissedAt: daysAgo(2), dismissReason: "Dust on the sensor" }),
      ];
      renderAs("DRIVER", <DashboardHome />, WITH_MAINTENANCE);
      expect(blocks().slice(0, 3)).toEqual(["action-list", "my-problems", "my-trips"]);
      expect(state.problemsAsked.at(-1)).toEqual({ reportedBy: "ME" });
      const rows = within(card("my-problems")).getAllByRole("listitem").map(text);
      expect(rows[0]).toContain("Problem 1");
      expect(rows[0]).toContain("Nobody is on it yet");
      expect(rows[1]).toContain("Hervé is on it");
      expect(rows[2]).toMatch(/Repaired by Hervé, .+/);
      expect(rows[3]).toContain("Not repaired: Dust on the sensor");
    });

    it("names nobody when no record says who did the repair, not even whoever took it", () => {
      const repair = { id: "33333333-3333-4333-8333-333333333333", number: 4, status: "COMPLETED" as const, sentBack: false, completedBy: null };
      state.problems = [reported(1, { status: "RESOLVED", resolvedAt: daysAgo(1), takenBy: actor(OTHER_ID, "Boris"), workOrders: [repair] })];
      renderAs("DRIVER", <DashboardHome />, WITH_MAINTENANCE);
      expect(text(card("my-problems"))).toContain("Repaired, ");
      expect(text(card("my-problems"))).not.toContain("Boris");
    });

    it("never says a truck is ready while it is still off the road", () => {
      state.problems = [reported(1, { status: "RESOLVED", resolvedAt: daysAgo(1), offRoad: { since: daysAgo(3), until: null } })];
      renderAs("DRIVER", <DashboardHome />, WITH_MAINTENANCE);
      expect(text(card("my-problems"))).toContain("Repaired, not back on the road yet");
    });

    it("are few and recent, and leave no card when there is none", () => {
      state.problems = [1, 2, 3, 4, 5].map((index) => reported(index));
      renderAs("DRIVER", <DashboardHome />, WITH_MAINTENANCE);
      expect(within(card("my-problems")).getAllByRole("listitem")).toHaveLength(4);
      cleanup();
      localStorage.clear();

      state.problems = [reported(1, { status: "RESOLVED", resolvedAt: daysAgo(15) })];
      renderAs("DRIVER", <DashboardHome />, WITH_MAINTENANCE);
      expect(slot("my-problems")).toBeNull();
      cleanup();

      state.problems = [reported(1)];
      renderAs("CASHIER", <DashboardHome />, WITH_MAINTENANCE);
      expect(slot("my-problems")).toBeNull();
    });
  });

  it("puts a driver's trips before their entries, only where trips are on", () => {
    state.missing = [];
    renderAs("DRIVER", <DashboardHome />);
    expect(blocks()).toEqual(["action-list", "my-trips", "my-missing-receipts", "my-entries"]);
    cleanup();
    renderAs("DRIVER", <DashboardHome />, ["CORE", "ASSETS", "FINANCE"]);
    expect(slot("my-trips")).toBeNull();
  });

  it.each(["DRIVER", "CASHIER", "FINANCE", "ADMIN"] as const)("shows %s their refused entries until they record them again", (role) => {
    state.refused = [entry(7, { status: "REJECTED", description: "Two front tyres" })];
    renderAs(role, <DashboardHome />);
    const refused = card("my-refused");
    expect(within(refused).getByRole("heading").textContent).toBe("My rejected entries");
    expect(text(refused)).toContain("Two front tyres");
    expect(within(refused).getByRole("link").getAttribute("href")).toBe(`/finance/entries/${entry(7).id}`);
    cleanup();
    state.refused = [];
    renderAs(role, <DashboardHome />);
    expect(slot("my-refused")).toBeNull();
  });

  describe("a refusal learnt after the page is drawn", () => {
    const identity = { username: "sali", workspaceSlug: "transports-ngwa" };
    const again = () => screen.getByTestId("again").click();
    /** Draws the same page again, as when a read comes back. */
    function Page() {
      const [, draw] = useState(0);
      return (
        <>
          <button data-testid="again" type="button" onClick={() => draw((times) => times + 1)} />
          <DashboardHome key="home" />
        </>
      );
    }
    beforeEach(() => {
      localStorage.removeItem("routiq.dashboard.v1");
      sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
      Element.prototype.scrollIntoView = vi.fn();
      state.missing = [];
    });
    afterEach(() => sessionStore.logout(identity));

    it("is said in a notice over the page, and opens in its place when asked", async () => {
      state.refused = undefined;
      renderAs("CASHIER", <Page />);
      expect(slot("my-refused")).toBeNull();
      expect(slot("refused-notice")).toBeNull();

      state.refused = [entry(7, { status: "REJECTED", description: "Two front tyres" })];
      act(again);
      expect(blocks()).toEqual(["money-todo", "action-list", "my-missing-receipts", "my-entries"]);
      expect(text(card("refused-notice"))).toContain("1 of your entries was rejected.");

      await userEvent.click(within(card("refused-notice")).getByRole("button", { name: "View" }));
      expect(blocks()).toEqual(["money-todo", "action-list", "my-refused", "my-missing-receipts", "my-entries"]);
      expect(text(card("my-refused"))).toContain("Two front tyres");
      expect(slot("refused-notice")).toBeNull();
    });

    it("keeps its card's place on the next visit, and says so when none is left", () => {
      state.refused = [entry(7, { status: "REJECTED" })];
      renderAs("CASHIER", <Page />);
      cleanup();

      state.refused = undefined;
      renderAs("CASHIER", <Page />);
      expect(blocks()).toContain("my-refused");
      state.refused = [];
      act(again);
      expect(text(card("my-refused"))).toContain("No rejected entries any more.");
      cleanup();

      renderAs("CASHIER", <Page />);
      expect(slot("my-refused")).toBeNull();
    });
  });

  it("says so when they have recorded nothing", () => {
    state.entries = [];
    renderAs("CASHIER", <DashboardHome />);
    expect(text(card("my-missing-receipts"))).toContain("All your receipts are in.");
    expect(text(card("my-entries"))).toContain("You haven't recorded any expense or revenue yet.");
  });
});

describe("saved dashboards", () => {
  const MINE: MyDashboard = {
    id: "0b7c1a52-3f0e-4c3a-9a51-6f5b1d1c2e3f",
    name: "Monday",
    version: 2,
    rows: [
      { layout: "halves", widgets: ["todo", "comingUp"] },
      { layout: "full", widgets: ["branches"] },
    ],
  };

  it("still open at their address, and the person who has one finds the list at the bottom", () => {
    state.mine = [MINE];
    renderAs("DIRECTOR", <DashboardHome />);
    expect(screen.getByRole("link", { name: "My dashboards" }).getAttribute("href")).toBe("/dashboards");
    cleanup();
    state.search = { dashboard: MINE.id };
    renderAs("DIRECTOR", <DashboardHome />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Monday");
    expect(blocks()).toEqual(["money-todo", "dashboard-coming-up", "money-branches"]);
  });

  it("falls back to the ordinary page for an address that names none of them", () => {
    state.search = { dashboard: MINE.id };
    renderAs("DIRECTOR", <DashboardHome />);
    expect(blocks()[0]).toBe("money-result");
  });
});

describe("Money overview", () => {
  beforeEach(() => {
    state.path = "/finance";
    state.todo = todo([document_(1), RECEIPTS]);
  });

  it("shows the result, the last expenses, where the money went and only what waits about money", () => {
    renderAs("FINANCE", <MoneyOverviewBlocks />);
    expect(blocks()).toEqual(["money-result", "money-latest", "money-categories", "money-todo", "money-months"]);
    const rows = within(card("money-todo")).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(text(rows[0])).toContain("4 entries have no receipt");
  });

  it("numbers its link to the whole list with what that list holds", () => {
    screenIs("wide");
    const receipts = ["XAF", "EUR", "USD", "GBP", "NGN", "CHF"].map((currency) => ({
      ...RECEIPTS,
      params: { ...RECEIPTS.params, currency },
    }));
    state.todo = todo([document_(1), ...receipts]);
    renderAs("FINANCE", <MoneyOverviewBlocks />);
    expect(within(card("money-todo")).getAllByRole("listitem")).toHaveLength(5);
    expect(within(card("money-todo")).getByRole("link", { name: "See all 7" }).getAttribute("href")).toBe("/to-do");
  });

  it.each([
    ["DIRECTOR", false],
    ["ADMIN", false],
    ["FINANCE", true],
    ["CASHIER", true],
  ] as const)("lists the money that waits for Finance and the cashier, whose own page this is (%s: %s)", (role, shown) => {
    renderAs(role, <MoneyOverviewBlocks />);
    expect(slot("money-todo") !== null).toBe(shown);
    expect(blocks().slice(0, 3)).toEqual(["money-result", "money-latest", "money-categories"]);
  });

  it("tells each expense by what it was for, when, paid to whom, the vehicle and the amount", () => {
    state.entries = [entry(1, { description: "Diesel, Douala to Kribi" }), entry(2, { status: "SUBMITTED" })];
    renderAs("FINANCE", <MoneyOverviewBlocks />);
    expect(state.asked[0]).toEqual({
      direction: "EXPENSE",
      sort: "economicDate:desc",
      economicFrom: "2026-10-01",
      economicTo: "2026-10-09",
    });
    const [counted, waiting] = within(card("money-latest")).getAllByRole("listitem");
    expect(text(counted)).toBe("Diesel, Douala to Kribi8 Oct · Total Akwa · VH00345 000 FCFA");
    expect(counted?.querySelector("a")?.getAttribute("href")).toBe(`/finance/entries/${entry(1).id}`);
    expect(text(waiting)).toContain("Fuel");
    expect(text(waiting)).toContain("To approve");
  });
});

describe("the pages behind the dashboard", () => {
  beforeEach(() => screenIs("wide"));

  it("lists everything that waits, then what falls due", () => {
    renderAs("DIRECTOR", <DashboardTodoPage />);
    expect(blocks()).toEqual(["money-todo", "dashboard-coming-up"]);
    expect(within(card("money-todo")).getAllByRole("listitem")).toHaveLength(7);
    expect(screen.getAllByRole("heading", { name: "To do" })).toHaveLength(1);
    expect(text(card("dashboard-coming-up"))).toContain("VH005 Roadworthiness test");
  });

  it("gives the cashier every row, without what falls due, which the server refuses them", () => {
    renderAs("CASHIER", <DashboardTodoPage />);
    expect(blocks()).toEqual(["money-todo"]);
    expect(within(card("money-todo")).getAllByRole("listitem")).toHaveLength(7);
  });

  it("lists every vehicle, then the lines that make the company's profit", () => {
    renderAs("DIRECTOR", <ProfitByVehiclePage />);
    const codes = [...document.querySelectorAll("tbody tr")].map((row) => row.textContent?.match(/VH\d+/)?.[0]);
    expect(codes).toEqual(["VH003", "VH002", "VH001"]);
    expect(document.querySelector("[data-line='companyProfit']")).not.toBeNull();
  });

  it("keeps the chosen branch's vehicles and names the others, so the lines still add up", () => {
    state.branchId = DLA;
    renderAs("DIRECTOR", <ProfitByVehiclePage />);
    const codes = [...document.querySelectorAll("tbody tr")].map((row) => row.textContent?.match(/VH\d+/)?.[0]);
    expect(codes).toEqual(["VH003", "VH001"]);
    expect(document.querySelector("[data-line='other']")).not.toBeNull();
  });

  it("says which days its period covers", () => {
    renderAs("DIRECTOR", <ProfitByVehiclePage />);
    expect(text(slot("profit-period"))).toBe("1–9 October");
  });

  it("lists every branch and says company costs are not split", () => {
    renderAs("DIRECTOR", <ProfitByBranchPage />);
    const rows = [...document.querySelectorAll("tbody tr")].map((row) => row.querySelector("td")?.textContent);
    expect(rows).toEqual(["Yaoundé", "Douala"]);
    expect(text(slot("company-costs-note"))).toBe("Company costs (640 000 FCFA) are not split by branch.");
  });

  it.each([
    ["VH003", ProfitByVehiclePage, () => ({ assetId: testOverview().vehicles?.find((row) => row.assetCode === "VH003")?.assetId })],
    ["Yaoundé", ProfitByBranchPage, () => ({ by: "VEHICLE", vehicleBranchId: testOverview().branches?.find((row) => row.name === "Yaoundé")?.branchId })],
  ] as const)("opens the sum behind the figure of %s, over the page's period", async (name, Page, narrowed) => {
    renderAs("DIRECTOR", <Page />);
    await userEvent.click(screen.getByRole("button", { name: new RegExp(name) }));
    const { from, to } = testOverview().period;
    expect(JSON.parse(screen.getByRole("dialog", { name }).dataset["figure"]!)).toEqual({ of: "PROFIT", from, to, ...narrowed() });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("exports every vehicle with its plate and whole figures, and the trips its km leave out", async () => {
    renderAs("DIRECTOR", <ProfitByVehiclePage />);
    const { name, headings, rows } = await exportedFile(userEvent.setup());
    expect(name).toMatch(/^profit-by-vehicle-2026-10-01-2026-10-09-/);
    expect(headings).toEqual(["Vehicle", "Plate", "Branch", "Activities", "Km", "Activities without km", "Revenue", "Expenses", "Profit"]);
    expect(rows).toEqual([
      ["VH003", "LT 003 AA", "Douala", 0, 0, 0, 0, 420_000, -420_000],
      ["VH002", null, "Yaoundé", 12, 4_800, 1, 5_560_000, 4_130_000, 1_430_000],
      ["VH001", "LT 001 AA", "Douala", 15, 5_100, 0, 4_000_000, 2_500_000, 1_500_000],
    ]);
  });

  it("leaves the km empty in the file when closed trips have none, and never a zero", async () => {
    const [first, second, third] = testOverview().vehicles ?? [];
    state.overview = testOverview({ vehicles: [first!, { ...second!, distanceKm: null, tripsWithoutKm: 12 }, third!] });
    renderAs("DIRECTOR", <ProfitByVehiclePage />);
    const { headings, rows } = await exportedFile(userEvent.setup());
    expect(rows[1]?.slice(headings.indexOf("Km"), headings.indexOf("Km") + 2)).toEqual([null, 12]);
  });

  it("exports the branches with their figures, and an internal fleet's costs alone", async () => {
    renderAs("DIRECTOR", <ProfitByBranchPage />);
    const profit = await exportedFile(userEvent.setup());
    expect(profit.name).toMatch(/^profit-by-branch-2026-10-01-2026-10-09-/);
    expect(profit.headings).toEqual(["Branch", "Vehicles", "Revenue", "Expenses", "Vehicle profit"]);
    expect(profit.rows).toEqual([
      ["Yaoundé", 1, 5_560_000, 4_130_000, 1_430_000],
      ["Douala", 2, 4_000_000, 2_920_000, 1_080_000],
    ]);
    cleanup();
    state.overview = internalFleetOverview();
    renderAs("DIRECTOR", <ProfitByBranchPage />);
    const costs = await exportedFile(userEvent.setup());
    expect(costs.name).toMatch(/^costs-by-branch-/);
    expect(costs.headings).toEqual(["Branch", "Vehicles", "Expenses"]);
  });

  it("names the file and its columns in a trucking company's words", async () => {
    applyPresetVocabulary(i18n, "TRUCKING");
    try {
      renderAs("DIRECTOR", <ProfitByVehiclePage />);
      const { name, headings } = await exportedFile(userEvent.setup());
      expect(name).toMatch(/^profit-by-truck-/);
      expect(headings.slice(0, 6)).toEqual(["Truck", "Plate", "Branch", "Trips", "Km", "Trips without km"]);
    } finally {
      applyPresetVocabulary(i18n, undefined);
    }
  });

  it("offers the branch tab only where there is more than one branch, and keeps the period", () => {
    state.search = { range: "12-months" };
    renderAs("DIRECTOR", <ProfitByVehiclePage />);
    expect(screen.getByRole("tab", { name: "By branch" }).getAttribute("href")).toBe("/profit-by-branch?range=12-months");
    cleanup();
    state.overview = testOverview({ branches: (testOverview().branches ?? []).slice(0, 1) });
    renderAs("DIRECTOR", <ProfitByVehiclePage />);
    expect(screen.queryByRole("tab", { name: /^By / })).toBeNull();
  });
});

describe("a period with nothing posted", () => {
  const emptied = (base: FinanceOverviewResponse, partsMinor = 0): FinanceOverviewResponse => {
    const zero = <T extends object>(row: T): T =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, key.endsWith("Minor") ? 0 : value])) as T;
    const [firstVehicle, ...otherVehicles] = base.vehicles!.map(zero);
    const [firstBranch, ...otherBranches] = base.branches!.map(zero);
    const vehicle = { ...firstVehicle!, expenseMinor: partsMinor, profitMinor: -partsMinor };
    return {
      ...base,
      counted: { ...base.counted, postedEntries: 0 },
      period: zero(base.period),
      changes: base.changes.map((change) => ({ ...change, currentMinor: 0 })),
      topExpenses: { categories: [], rest: null },
      topVehicles: { ...base.topVehicles!, vehicles: partsMinor === 0 ? [] : [{ ...base.topVehicles!.vehicles[0]!, ...vehicle }], others: null },
      companyProfit: {
        ...base.companyProfit!,
        period: { ...zero(base.companyProfit!.period), partsFromStoreMinor: partsMinor },
      },
      vehicles: [vehicle, ...otherVehicles],
      branches: [{ ...firstBranch!, expenseMinor: partsMinor, vehicleProfitMinor: -partsMinor }, ...otherBranches],
    };
  };

  it.each([
    ["the first page", DashboardHome],
    ["Profit by vehicle", ProfitByVehiclePage],
    ["Profit by branch", ProfitByBranchPage],
  ])("prints no amount of 0 on %s, on a computer or a phone, for a transporter or an internal fleet", (_, Page) => {
    for (const overview of [emptied(testOverview()), emptied(internalFleetOverview())]) {
      for (const size of ["wide", "narrow"] as const) {
        screenIs(size);
        state.mobile = size === "narrow";
        state.overview = overview;
        const { container } = renderAs("DIRECTOR", <Page />);
        expect(text(container)).not.toMatch(/(^|[^\d\s])\s*0\s(FCFA|XAF)/);
        cleanup();
      }
    }
  });

  it("says so for each branch and under the vehicles, instead of a profit of 0", () => {
    screenIs("wide");
    state.overview = emptied(testOverview());
    renderAs("DIRECTOR", <ProfitByBranchPage />);
    for (const row of document.querySelectorAll("tbody tr")) expect(text(row)).toContain("Nothing counted yet");
    expect(slot("company-costs-note")).toBeNull();
    cleanup();
    renderAs("DIRECTOR", <ProfitByVehiclePage />);
    expect(text(document.querySelector("[data-line='companyProfit']"))).toContain("Nothing counted yet");
  });

  it("still shows the parts a vehicle took from the store", () => {
    screenIs("wide");
    state.overview = emptied(testOverview(), 150_000);
    renderAs("DIRECTOR", <DashboardHome />);
    expect(within(card("money-vehicles")).getAllByRole("listitem").map(text)).toEqual([expect.stringContaining("Loss 150 000 FCFA")]);
    expect(text(card("money-vehicles"))).toContain("Includes 150 000 FCFA of parts from the store.");
  });
});
