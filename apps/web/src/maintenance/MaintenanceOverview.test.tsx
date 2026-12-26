// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { MeResponse, OwedItem, Role } from "@routiq/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { MeCtx } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { makeOwed } from "../test/settlements.js";
import { testUsage } from "../overview/test-usage.js";
import { MaintenanceOverview } from "./MaintenanceOverview.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, search, children, ...props }: { to: string; params?: { assetId: string }; search?: Record<string, string>; children?: ReactNode }) => {
    const path = params === undefined ? to : to.replace("$assetId", params.assetId);
    return (
      <a href={search === undefined ? path : `${path}?${new URLSearchParams(search).toString()}`} {...props}>
        {children}
      </a>
    );
  },
}));

const SUMMARY = {
  openIssues: 3,
  unplannedIssues: 2,
  unplannedSafetyCritical: 1,
  grounded: 1,
  firstGrounded: { assetId: "a3", assetCode: "VH003", since: "2026-10-01T08:00:00.000Z" },
  approvedWorkOrders: 1,
  openWorkOrders: 2,
  waitingApproval: 1,
  waitingCompletion: 0,
  averageRepairDays: 3.5,
  repairsCounted: 4,
  repairWindowDays: 90,
  repairCost: { amountMinor: 640000, currency: "XAF", workOrders: 4 },
};

const problem = (id: string, assetCode: string, description: string, safetyCritical: boolean) => ({
  code: "ISSUE_UNPLANNED",
  severity: safetyCritical ? "CRITICAL" : "WARNING",
  link: { kind: "operational_issue", id, number: "1" },
  asset: { id: `asset-${id}`, assetCode },
  branchId: "b",
  since: "2026-10-09T08:00:00.000Z",
  params: { description, safetyCritical },
});

const ROWS = [problem("i2", "VH006", "Brakes squeal", true), problem("i1", "VH001", "Left mirror broken", false)];

/** The page as `role` opens it; answers with the address the To do was asked at. */
function renderWith(
  summary: unknown,
  { usage = testUsage(), rows = ROWS, role = "ADMIN" as Role, owed = [] }: { usage?: unknown; rows?: unknown[]; role?: Role; owed?: OwedItem[] } = {},
) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url);
      if (href.startsWith("/v1/todo")) asked.push(href);
      const body = href.startsWith("/v1/todo")
        ? { businessDate: "2026-10-09", scope: { ambientBranch: "IGNORED", branchIds: "ALL" }, rows, totalCount: rows.length }
        : href.startsWith("/v1/assets/usage")
          ? usage
          : href.startsWith("/v1/maintenance/inbox")
            ? { sections: [], doneWindowDays: 7 }
            : href.startsWith("/v1/finance/owed")
              ? { items: owed, nextCursor: null, totals: owed.map(({ owed: { kind, amountMinor } }) => ({ kind, currency: "XAF", count: 1, amountMinor })) }
              : summary;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  const me = {
    workspace: { id: "ws", slug: "ws-1", displayName: "Compagnie" },
    principal: { id: "p1", username: "ada", displayName: "Ada" },
    role,
    branchScope: "ALL",
    capabilities: [],
    capabilityBounds: [],
    enabledModules: ["CORE", "ASSETS", "FINANCE", "MAINTENANCE", "INVENTORY"],
  } as unknown as MeResponse;
  const page = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={me}>
        <MaintenanceOverview onAction={() => undefined} />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
  return { ...page, asked };
}

const linkOf = (name: string) => screen.getByRole("link", { name }).getAttribute("href");

describe("Maintenance › Overview (#665)", () => {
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
    renderWith(SUMMARY);
    await screen.findByText("VH003 · since 1 October 2026");
    expect(linkOf("Repairs to plan")).toBe("/maintenance/problems?only=to-plan");
    expect(linkOf("Off the road")).toBe("/assets/list?availability=GROUNDED");
    expect(linkOf("Repairs under way")).toBe("/maintenance/work-orders?only=open");
    expect(linkOf("Repair cost")).toBe("/maintenance/work-orders?status=COMPLETED");
    expect(screen.getByText("1 waits for a yes")).toBeTruthy();
  });

  it("says a repair took less than a day instead of 0 days", async () => {
    renderWith({ ...SUMMARY, averageRepairDays: 0 });
    expect(await screen.findByText("Less than a day")).toBeTruthy();
    expect(screen.queryByText(/^0 days?$/)).toBeNull();
  });

  it("drops the repair cost tile for a role the server withholds it from", async () => {
    renderWith({ ...SUMMARY, repairCost: null });
    await screen.findByText("VH003 · since 1 October 2026");
    expect(screen.queryByRole("link", { name: "Repair cost" })).toBeNull();
  });

  it("asks no to-do for a manager: their To do is the Dashboard's", async () => {
    const { asked, container } = renderWith(SUMMARY);
    await screen.findByText("Nothing to do");
    expect(asked).toEqual([]);
    expect(container.querySelector("[data-slot=to-do-list]")).toBeNull();
  });

  it("gives a technician, who opens on this page, what else waits for them, each row opening its record", async () => {
    const { asked, container } = renderWith(SUMMARY, { role: "TECHNICIAN" });
    await vi.waitFor(() => expect(container.querySelectorAll("[data-slot=to-do-row]")).toHaveLength(2));
    expect(asked).toEqual(["/v1/todo?oneRowPerVehicle=true&about=besides-inbox"]);
    const todo = within(container.querySelector("[data-slot=to-do-list]") as HTMLElement);
    expect(todo.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/assets/asset-i2/maintenance?panel=issue%3Ai2",
      "/assets/asset-i1/maintenance?panel=issue%3Ai1",
    ]);
  });

  it("puts the inbox above the figures for a technician, and for a manager only on a phone", async () => {
    const inboxFirst = (container: HTMLElement) => {
      const inbox = screen.getByText("Nothing to do");
      const figures = container.querySelector("[data-slot=metric-strip]") as HTMLElement;
      return Boolean(inbox.compareDocumentPosition(figures) & Node.DOCUMENT_POSITION_FOLLOWING);
    };
    const technician = renderWith(SUMMARY, { role: "TECHNICIAN", rows: [] });
    await screen.findByText("Nothing to do");
    expect(inboxFirst(technician.container)).toBe(true);
    technician.unmount();
    const manager = renderWith(SUMMARY);
    await screen.findByText("Nothing to do");
    expect(inboxFirst(manager.container)).toBe(false);
    manager.unmount();
    vi.stubGlobal("innerWidth", 360);
    const phone = renderWith(SUMMARY);
    await screen.findByText("Nothing to do");
    expect(inboxFirst(phone.container)).toBe(true);
  });

  it("tells a technician what the cash desk owes them above their inbox, and nobody else", async () => {
    const owed = [makeOwed({ isYou: true, canPay: false })];
    const { unmount } = renderWith(SUMMARY, { role: "TECHNICIAN", rows: [], owed });
    const line = await screen.findByRole("button", { name: /The cash desk owes you 35.000.FCFA/ });
    await screen.findByText("Nothing to do");
    const after = (first: Element, second: Element) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(line, screen.getByText("Nothing to do"))).toBe(true);
    unmount();
    const manager = renderWith(SUMMARY, { owed });
    await screen.findByText("VH003 · since 1 October 2026");
    expect(manager.container.querySelector("[data-slot=my-balance]")).toBeNull();
  });

  it("leaves the card out when nothing else waits", async () => {
    const { asked, container } = renderWith(SUMMARY, { role: "TECHNICIAN", rows: [] });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await screen.findByText("Nothing to do");
    expect(container.querySelector("[data-slot=to-do-list]")).toBeNull();
  });

  it("shows the first five rows, and the others on request", async () => {
    const rows = Array.from({ length: 7 }, (_, index) => problem(`p${index}`, `VH01${index}`, "Mirror", false));
    const { container } = renderWith(SUMMARY, { rows, role: "TECHNICIAN" });
    const more = await screen.findByRole("button", { name: "See all 7" });
    expect(container.querySelectorAll("[data-slot=to-do-row]")).toHaveLength(5);
    fireEvent.click(more);
    expect(container.querySelectorAll("[data-slot=to-do-row]")).toHaveLength(7);
  });

  it("shows no revenue and no profit: repair cost comes from work orders only", async () => {
    renderWith(SUMMARY);
    await screen.findByText("VH003 · since 1 October 2026");
    expect(screen.queryByText(/revenue|profit/i)).toBeNull();
  });

  it("draws days off the road per month, the current month partial and said so (#668)", async () => {
    const { container } = renderWith(SUMMARY);
    await vi.waitFor(() => expect(container.querySelectorAll("[data-slot=month-column]")).toHaveLength(12));
    expect(screen.getByRole("button", { name: "October (so far): 12 vehicle-days off the road" })).toBeTruthy();
    expect(screen.getByText("October is partial (9 days).")).toBeTruthy();
    expect(linkOf("Open repairs")).toBe("/maintenance/work-orders");
  });

  it("opens a month on the vehicles its days belong to, each leading to its repairs (#883)", async () => {
    renderWith(SUMMARY);
    fireEvent.click(await screen.findByRole("button", { name: "October (so far): 12 vehicle-days off the road" }));
    const month = await screen.findByRole("dialog", { name: "October 2026 (so far)" });
    const rows = within(month).getAllByRole("link");
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringMatching(/^VH003.*10 days$/), expect.stringMatching(/^VH012.*2 days$/)]);
    expect(rows[0]!.getAttribute("href")).toBe("/assets/a3/maintenance");
    expect(within(month).getByText("12 days")).toBeTruthy();
  });

  it("says so when no vehicle stopped in the month it opens", async () => {
    const usage = testUsage();
    const [first, ...others] = usage.offRoadByMonth!;
    renderWith(SUMMARY, { usage: { ...usage, offRoadByMonth: [{ ...first!, days: 0, vehicles: [] }, ...others] } });
    fireEvent.click(await screen.findByRole("button", { name: "November: 0 vehicle-days off the road" }));
    expect(await screen.findByText("No vehicle was off the road that month.")).toBeTruthy();
  });

  it("says in one sentence that nothing was off the road, instead of drawing zeros", async () => {
    const usage = testUsage();
    const quiet = { ...usage, offRoadByMonth: usage.offRoadByMonth!.map((month) => ({ ...month, days: 0 })) };
    const { container } = renderWith(SUMMARY, { usage: quiet });
    expect(await screen.findByText(/off the road in the last 12 months/)).toBeTruthy();
    expect(container.querySelectorAll("[data-slot=month-column]")).toHaveLength(0);
  });

  it("leaves the chart out while Maintenance is off", async () => {
    const { container } = renderWith(SUMMARY, { usage: { ...testUsage(), offRoadByMonth: null } });
    await screen.findByText("VH003 · since 1 October 2026");
    await vi.waitFor(() => expect(container.querySelector("[data-slot=days-off-road]")).toBeNull());
  });

  it("says each figure once: the tiles with what they were counted from, and no sentence or summary beside them", async () => {
    const { container } = renderWith({
      ...SUMMARY,
      notice: {
        today: "2026-10-09",
        schedule: "MONDAY_AND_MONTH_START",
        scheduledOn: "2026-10-05",
        scheduledToday: null,
        changes: [
          { kind: "VEHICLE_GROUNDED", key: "G1", assetId: "a3", assetCode: "VH003", since: "2026-10-07T08:00:00.000Z" },
        ],
      },
    });
    await screen.findByText("4 repairs in the last 90 days");
    expect(screen.queryByText(/^Repair time and cost/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show summary" })).toBeNull();
    // The vehicle off the road is named by its tile.
    expect(screen.getByText("VH003 · since 1 October 2026")).toBeTruthy();
  });
});
