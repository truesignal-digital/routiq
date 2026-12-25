// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModuleCode, Role } from "@routiq/contracts";
import { i18n } from "../i18n/index.js";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { testUsage } from "../overview/test-usage.js";
import { TrucksOverview } from "./TrucksOverview.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, search, children, ...props }: { to: string; search?: Record<string, string>; children?: ReactNode }) => (
    <a href={search === undefined ? to : `${to}?${new URLSearchParams(search).toString()}`} {...props}>
      {children}
    </a>
  ),
}));

const scope = { ambientBranch: "IGNORED", branchIds: "ALL" };

const OVERVIEW = {
  total: 12,
  canDrive: 10,
  grounded: { count: 1, first: { assetId: "a3", assetCode: "VH003", since: "2026-10-01T08:00:00.000Z" } },
  idle: { count: 1, days: 5, first: { assetId: "a12", assetCode: "VH012", lastTripAt: null } },
};

const MONEY = {
  asOf: "2026-10-09T08:00:00.000Z",
  currency: "XAF",
  range: "THIS_MONTH",
  branchId: null,
  view: "PROFIT",
  period: { from: "2026-10-01", to: "2026-10-09", revenueMinor: 900000, expenseMinor: 500000, profitMinor: 400000 },
  comparison: { from: "2026-09-01", to: "2026-09-09", revenueMinor: 0, expenseMinor: 0, profitMinor: 0 },
  series: [],
  changes: [],
  stockMoves: null,
  expensesByCategory: [],
  topExpenses: { categories: [], rest: null },
  topVehicles: null,
  vehicles: [
    { assetId: "a1", assetCode: "VH001", registrationNumber: null, branchId: "b", tripsClosed: 3, distanceKm: 1200, tripsWithoutKm: 0, hasEntries: true, revenueMinor: 600000, expenseMinor: 200000, profitMinor: 400000 },
    { assetId: "a2", assetCode: "VH002", registrationNumber: null, branchId: "b", tripsClosed: 1, distanceKm: null, tripsWithoutKm: 1, hasEntries: true, revenueMinor: 0, expenseMinor: 86000, profitMinor: -86000 },
    { assetId: "a9", assetCode: "TR001", registrationNumber: null, branchId: "b", tripsClosed: 0, distanceKm: null, tripsWithoutKm: 0, hasEntries: false, revenueMinor: 0, expenseMinor: 0, profitMinor: 0 },
  ],
  branches: [],
  companyProfit: null,
  counted: { postedEntries: 4, comparisonPostedEntries: 0, closedTrips: 4 },
  notCounted: { waitingApproval: { count: 0, amountMinor: 0, revenueMinor: 0, expenseMinor: 0 }, missingReceipt: { count: 0, amountMinor: 0 }, openTrips: 0, otherCurrencyEntries: 0 },
};

const BODIES: [string, unknown][] = [
  ["/v1/assets/overview", OVERVIEW],
  ["/v1/assets/summary", { total: 12, inService: 11, attention: 2 }],
  ["/v1/coming-up", {
    businessDate: "2026-10-09",
    windowDays: 30,
    scope,
    rows: [{
      code: "DOCUMENT_DUE",
      link: { kind: "document", id: "d5", number: null },
      asset: { id: "a5", assetCode: "VH005" },
      branchId: null,
      dueDate: "2026-10-15",
      params: { daysLeft: 6, documentTypeLabelFr: "Visite technique", documentTypeLabelEn: "Roadworthiness test" },
    }],
    totalCount: 1,
    notCounted: ["SERVICE_DUE_BY_KM"],
  }],
  ["/v1/todo", { businessDate: "2026-10-09", scope, rows: [], totalCount: 0 }],
  ["/v1/finance/overview", MONEY],
  ["/v1/assets/usage", testUsage()],
];

let requested: string[] = [];

function renderAs(role: Role, enabledModules: ModuleCode[] = ["CORE", "ASSETS", "DOCUMENTS", "FINANCE", "ACTIVITIES", "MAINTENANCE"], overview: unknown = OVERVIEW, usage?: unknown) {
  requested = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url);
      requested.push(href);
      const body =
        href.startsWith("/v1/assets/overview") ? overview
        : usage !== undefined && href.startsWith("/v1/assets/usage") ? usage
        : BODIES.find(([prefix]) => href.startsWith(prefix))?.[1];
      return new Response(JSON.stringify(body ?? {}), { status: 200 });
    }),
  );
  const me: MeContext = {
    workspaceId: "ws",
    principalId: "p",
    principalType: "HUMAN",
    membershipId: "m",
    role,
    branchScope: "ALL",
    enabledModules,
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
    displayName: "Emilienne Ngo",
    workspaceName: "Transports Ngwa",
  };
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={me}>
        <TrucksOverview />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
}

const linkOf = (name: string) => screen.getByRole("link", { name }).getAttribute("href");

describe("Trucks › Overview (#665)", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });
  afterAll(async () => {
    await i18n.changeLanguage("fr-CM");
  });
  beforeEach(() => {
    sessionStore.save({ username: "ada", workspaceSlug: "ws-1", token: "tok", expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout({ username: "ada", workspaceSlug: "ws-1" });
  });

  it("opens each tile's tab already filtered", async () => {
    renderAs("ADMIN");
    await screen.findByText(/^of 12/);
    expect(linkOf("Can drive")).toBe("/assets/list?availability=CAN_DRIVE");
    expect(linkOf("Off the road")).toBe("/assets/list?availability=GROUNDED");
    // Five tiles at most: with every module on, Attention gives its place to "on the road".
    expect(screen.queryByRole("link", { name: "Attention" })).toBeNull();
    expect(linkOf("Papers to renew")).toBe("/assets/documents");
    expect(linkOf("Idle 5+ days")).toBe("/assets/list?availability=IDLE");
    expect(await screen.findByText("First: VH005 · 15 October 2026")).toBeTruthy();
    expect(screen.getByText("VH012 · never")).toBeTruthy();
    // Every truck is accounted for, and the date is the same one Maintenance gives.
    expect(screen.getByText("of 12 · 1 not in service")).toBeTruthy();
    expect(screen.getByText("VH003 · since 1 October 2026")).toBeTruthy();
  });

  it("names the day an idle truck last worked, and leaves out a count of trucks not in service when there is none", async () => {
    const first = { assetId: "a12", assetCode: "VH012", lastTripAt: "2026-07-29T12:00:00.000Z" };
    renderAs("ADMIN", undefined, { ...OVERVIEW, canDrive: 11, idle: { count: 1, days: 5, first } });
    expect(await screen.findByText("of 12")).toBeTruthy();
    expect(screen.getByText("VH012 · last activity 29 July 2026")).toBeTruthy();
  });

  it("counts on the documents tile the expired papers the list under it shows", async () => {
    const expired = (id: string, assetCode: string, expiresAt: string, daysLeft: number) => ({
      code: "DOCUMENT_EXPIRED",
      severity: "CRITICAL",
      link: { kind: "document", id, number: null },
      asset: { id: `a-${id}`, assetCode },
      branchId: null,
      since: `${expiresAt}T00:00:00.000Z`,
      params: { expiresAt, daysLeft, documentTypeLabelFr: "Assurance", documentTypeLabelEn: "Insurance" },
    });
    const todo = BODIES.find(([prefix]) => prefix === "/v1/todo")!;
    const empty = todo[1];
    todo[1] = { businessDate: "2026-10-09", scope, rows: [expired("d1", "VH001", "2026-10-01", -8), expired("d2", "VH002", "2026-09-20", -19)], totalCount: 2 };
    try {
      renderAs("ADMIN");
      expect(await screen.findByText("VH002 · Insurance")).toBeTruthy();
      expect(linkOf("Papers to renew")).toBe("/assets/documents");
      const value = () => document.querySelector('[data-metric="documents-due"] [data-slot="metric-value"]')?.textContent;
      await waitFor(() => expect(value()).toBe("3"));
      expect(screen.getByText("First: VH002 · 20 September 2026")).toBeTruthy();
    } finally {
      todo[1] = empty;
    }
  });

  it("lists the papers due with one button each, and says behind the (i) what is counted", async () => {
    renderAs("ADMIN");
    expect(await screen.findByText("VH005 · Roadworthiness test")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Renew" }).getAttribute("href")).toBe("/assets/a5/documents?panel=document%3Ad5");
    expect(screen.queryByText(/Services by km are not counted/)).toBeNull();
    const card = screen.getByText("VH005 · Roadworthiness test").closest<HTMLElement>("[data-slot=card]")!;
    await userEvent.click(within(card).getByRole("button", { name: "How this is calculated" }));
    expect(await screen.findByText("Expired, or expiring in the next 30 days.")).toBeTruthy();
    expect(screen.getByText(/Services by km are not counted/)).toBeTruthy();
  });

  it("shows profit by truck, losses first and in words, to the roles that read profit", async () => {
    const { container } = renderAs("ADMIN");
    await waitFor(() => expect(container.querySelectorAll("[data-slot=profit-bars-row]")).toHaveLength(2));
    const rows = [...container.querySelectorAll("[data-slot=profit-bars-row]")].map((row) => row.textContent);
    expect(rows[0]).toContain("VH002");
    expect(rows[0]).toMatch(/Loss/);
    expect(rows[1]).toMatch(/Profit/);
    // Each result opens the sum behind it; the full list is one link away.
    expect(within(container.querySelector("[data-slot=profit-by-truck]") as HTMLElement).getByRole("button", { name: /VH002/ })).toBeTruthy();
    expect(linkOf("See every vehicle")).toBe("/profit-by-vehicle");
    // A trailer with no trip and no money is not a truck that earned nothing.
    expect(screen.queryByText("TR001")).toBeNull();
  });

  it("never shows a technician revenue or profit, and never asks for it", async () => {
    renderAs("TECHNICIAN");
    await screen.findByText(/^of 12/);
    expect(screen.queryByText(/profit|revenue/i)).toBeNull();
    expect(requested.some((href) => href.startsWith("/v1/finance"))).toBe(false);
  });

  it("drops the tiles of a module that is off instead of reading zero", async () => {
    renderAs("ADMIN", ["CORE", "ASSETS"], { ...OVERVIEW, grounded: null, idle: null });
    await screen.findByText(/^of 12/);
    expect(screen.queryByRole("link", { name: "Off the road" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Idle 5+ days" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Papers to renew" })).toBeNull();
    expect(requested.some((href) => href.startsWith("/v1/coming-up"))).toBe(false);
    expect(linkOf("Attention")).toBe("/assets/list?status=ATTENTION");
  });

  it("tiles the share of recorded days on the road, against the 30 days before, and says the missing days behind the (i) (#668)", async () => {
    const { container } = renderAs("ADMIN");
    await waitFor(() => expect(container.querySelector("[data-metric=on-the-road] [data-slot=metric-value]")?.textContent).toBe("57%"));
    const tile = container.querySelector<HTMLElement>("[data-metric=on-the-road]")!;
    expect(tile.textContent).toContain("On the road, last 30 days");
    expect(tile.textContent).toContain("Less than the 30 days before");
    expect(tile.textContent).not.toMatch(/pts|not recorded/);
    await userEvent.click(within(tile).getByRole("button", { name: "How this is calculated" }));
    expect(await screen.findByText(/10 days are not recorded, so they are left out\./)).toBeTruthy();
    expect(container.querySelector("[data-slot=km-coverage]")?.textContent).toBe(
      "This month, km are known for 3 of 4 vehicles: 1 activity has no km.",
    );
  });

  it("draws the fleet board for a technician too, each truck linked, with no money in it", async () => {
    const { container } = renderAs("TECHNICIAN");
    await waitFor(() => expect(container.querySelectorAll("[data-slot=fleet-board-row]")).toHaveLength(4));
    expect(screen.getByText("Fleet board")).toBeTruthy();
    expect(screen.getByRole("link", { name: "VH007" }).getAttribute("href")).toBe("/assets/a7");
    expect(screen.getByRole("img", { name: "VH003 · 9 Oct · Off the road" })).toBeTruthy();
    expect(screen.queryByText("Status from activities, repairs and problems.")).toBeNull();
    const board = screen.getByText("Fleet board").closest<HTMLElement>("[data-slot=fleet-board-card]")!;
    await userEvent.click(within(board).getByRole("button", { name: "How this is calculated" }));
    expect(await screen.findByText("Status from activities, repairs and problems.")).toBeTruthy();
    expect(screen.queryByText(/profit|revenue/i)).toBeNull();
  });

  it("says what each km cost to the roles that read money, and nothing about it to the others", async () => {
    const { container } = renderAs("DIRECTOR");
    await waitFor(() => expect(container.querySelector("[data-slot=cost-per-km]")).not.toBeNull());
    expect(container.querySelector("[data-slot=cost-per-km]")?.textContent).toBe("This month, each km cost 498\u00a0FCFA: 1\u00a0992\u00a0000\u00a0FCFA spent over 4\u00a0000 km.");
    cleanup();

    const usage = testUsage();
    renderAs("TECHNICIAN", undefined, OVERVIEW, {
      ...usage,
      money: null,
      vehicles: usage.vehicles.map((vehicle) => ({ ...vehicle, money: null })),
    });
    await screen.findByText(/km are known for 3 of 4/);
    expect(screen.queryByText(/each km cost/)).toBeNull();
  });

  it("names the trip nobody ended and links to it, unless this person may not open it", async () => {
    const usage = testUsage();
    const forgotten = (activityId: string | null) => ({
      ...usage,
      forgottenTrips: { count: 3, first: { activityId, assetCode: "VH003", since: "2026-07-29" } },
    });
    const { container } = renderAs("DIRECTOR", undefined, OVERVIEW, forgotten("trip-1"));
    const line = () => container.querySelector("[data-slot=forgotten-trips]")?.textContent;
    await waitFor(() =>
      expect(line()).toContain(
        "VH003 has an activity open since 29 July 2026: is it finished? Those days are not counted as on the road. 2 other activities are in the same case.",
      ),
    );
    expect(screen.getByRole("link", { name: "Open the activity" }).getAttribute("href")).toBe("/activities/$activityId");
    cleanup();

    renderAs("DRIVER", undefined, OVERVIEW, forgotten(null));
    await screen.findByText(/VH003 has an activity open/);
    expect(screen.queryByRole("link", { name: "Open the activity" })).toBeNull();
  });

  it("says the share is not recorded when no day was, never 0 %", async () => {
    const usage = testUsage();
    BODIES.splice(BODIES.findIndex(([prefix]) => prefix === "/v1/assets/usage"), 1, [
      "/v1/assets/usage",
      { ...usage, onTheRoad: { last: { tripDays: 0, recordedDays: 0, notRecordedDays: 120 }, previous: usage.onTheRoad.previous } },
    ]);
    const { container } = renderAs("ADMIN");
    await waitFor(() =>
      expect(container.querySelector("[data-metric=on-the-road] [data-slot=metric-value]")?.textContent).toBe("Not recorded"),
    );
    await userEvent.click(
      within(container.querySelector<HTMLElement>("[data-metric=on-the-road]")!).getByRole("button", { name: "How this is calculated" }),
    );
    expect(await screen.findByText(/120 days are not recorded/)).toBeTruthy();
    BODIES.splice(BODIES.findIndex(([prefix]) => prefix === "/v1/assets/usage"), 1, ["/v1/assets/usage", usage]);
  });

  it("says the others have neither readings nor a finished activity when no km is known and none is missing", async () => {
    const usage = testUsage();
    BODIES.splice(BODIES.findIndex(([prefix]) => prefix === "/v1/assets/usage"), 1, [
      "/v1/assets/usage",
      {
        ...usage,
        vehicles: usage.vehicles.map((vehicle) => ({ ...vehicle, period: { km: 0, known: true, tripsClosed: 0, tripsFromOdometer: 0, tripsWithoutKm: 0 } })),
        km: { ...usage.km, period: { vehicles: 4, knownVehicles: 0, knownKm: 0 } },
      },
    ]);
    const { container } = renderAs("ADMIN");
    await waitFor(() =>
      expect(container.querySelector("[data-slot=km-coverage]")?.textContent).toBe(
        "This month, km are known for 0 of 4 vehicles: the others have neither km readings nor a finished activity.",
      ),
    );
    BODIES.splice(BODIES.findIndex(([prefix]) => prefix === "/v1/assets/usage"), 1, ["/v1/assets/usage", usage]);
  });

  it("never repeats its tiles in a summary, even on a Monday", async () => {
    localStorage.clear();
    renderAs("ADMIN", undefined, {
      ...OVERVIEW,
      notice: { today: "2026-10-05", schedule: "MONDAY_AND_MONTH_START", scheduledOn: "2026-10-05", scheduledToday: "MONDAY", changes: [] },
    });
    await screen.findByText(/^of 12/);
    expect(screen.queryByRole("region", { name: "Summary" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show summary" })).toBeNull();
  });
});
