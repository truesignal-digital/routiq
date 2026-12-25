// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { sessionStore } from "../auth/store.js";
import { testUsage } from "../overview/test-usage.js";
import { TripsOverview } from "./TripsOverview.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, search, children, ...props }: { to: string; search?: Record<string, string>; children?: ReactNode }) => (
    <a href={search === undefined ? to : `${to}?${new URLSearchParams(search).toString()}`} {...props}>
      {children}
    </a>
  ),
}));

const WEEKS = Array.from({ length: 12 }, (_, index) => {
  const day = new Date(Date.UTC(2026, 6, 20 + index * 7));
  const end = new Date(day.getTime() + 6 * 86_400_000);
  return { from: day.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10), started: index + 1, closed: index };
});

const SUMMARY = {
  week: { from: "2026-10-05", to: "2026-10-11" },
  thisWeek: 6,
  weekClosed: 4,
  open: 5,
  oldestOpen: { id: "t1", activityNumber: "DLA-2026-00031", startedAt: "2026-10-06T06:00:00.000Z", assetCode: "VH006" },
  incomplete: 5,
  closedMissing: { fuel: 3, km: 2 },
  weekKm: 1840,
  weeks: WEEKS,
};

function renderWith(summary: unknown, usage: unknown = testUsage()) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) =>
      new Response(JSON.stringify(String(url).startsWith("/v1/assets/usage") ? usage : summary), { status: 200 }),
    ),
  );
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TripsOverview />
    </QueryClientProvider>,
  );
}

const linkOf = (name: string | RegExp) => screen.getByRole("link", { name }).getAttribute("href");

describe("Trips › Overview (#665)", () => {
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

  it("opens each tile's list already filtered to what it counted", async () => {
    renderWith(SUMMARY);
    await screen.findByText("3 without fuel · 2 without km");
    expect(linkOf("Closed this week")).toBe("/activities/list?status=CLOSED&from=2026-10-05&to=2026-10-11");
    // Started this week reads in the weekly chart; its tile made room for km driven empty (#668).
    expect(screen.queryByRole("link", { name: "This week" })).toBeNull();
    expect(linkOf("In progress")).toBe("/activities/list?status=OPEN");
    expect(linkOf("Closed with missing data")).toBe("/activities/list?completeness=COMPLETE_WITH_EXCEPTIONS");
    expect(screen.getByText("1,840 km")).toBeTruthy();
  });

  it("draws twelve weeks, each column a link to its week", async () => {
    const { container } = renderWith(SUMMARY);
    await screen.findByText("3 without fuel · 2 without km");
    const columns = container.querySelectorAll("[data-slot=week-column] a");
    expect(columns).toHaveLength(12);
    expect(columns[11]?.getAttribute("href")).toBe(`/activities/list?from=${WEEKS[11]!.from}&to=${WEEKS[11]!.to}`);
    expect(columns[11]?.getAttribute("aria-label")).toContain("12 started, 11 closed");
  });

  it("says in one sentence that no week had a trip, instead of drawing zeros", async () => {
    const { container } = renderWith({ ...SUMMARY, weeks: WEEKS.map((week) => ({ ...week, started: 0, closed: 0 })) });
    expect(await screen.findByText("Nothing started in the last 12 weeks.")).toBeTruthy();
    expect(container.querySelectorAll("[data-slot=week-column]")).toHaveLength(0);
  });

  it("lists what is left to close, one button each", async () => {
    const { container } = renderWith(SUMMARY);
    await screen.findByText("5 still open");
    const todo = within(container.querySelector("[data-slot=to-do-list]") as HTMLElement);
    expect(todo.getByText("DLA-2026-00031").closest("p")?.textContent).toBe(
      "Oldest: DLA-2026-00031 on VH006, started 6 October 2026",
    );
    expect(todo.getByText("3 closed without fuel")).toBeTruthy();
    expect(todo.getByText("2 closed without km")).toBeTruthy();
    const buttons = todo.getAllByRole("link", { name: "Open the list" }).map((link) => link.getAttribute("href"));
    expect(buttons).toEqual([
      "/activities/list?status=OPEN",
      "/activities/list?missing=fuel",
      "/activities/list?missing=km",
    ]);
  });

  it("leaves fuel out while Money is off: not counted is never none", async () => {
    renderWith({ ...SUMMARY, closedMissing: { fuel: null, km: 2 } });
    expect(await screen.findByText("2 without km · fuel not counted: Money is off")).toBeTruthy();
    expect(screen.queryByText(/without fuel/)).toBeNull();
  });

  it.each([
    [{ fuel: 1, km: 2 }, "1 without fuel · 2 without km"],
    [{ fuel: 1, km: 0 }, "1 without fuel"],
    [{ fuel: 0, km: 2 }, "2 without km"],
    [{ fuel: null, km: 0 }, "Fuel not counted: Money is off"],
    [{ fuel: 0, km: 0 }, null],
  ])("names only what is missing in the tile: %o", async (closedMissing, words) => {
    const { container } = renderWith({ ...SUMMARY, closedMissing });
    await screen.findByText("5 still open");
    const text = container.querySelector("[data-metric=incomplete]")?.textContent ?? "";
    if (words === null) expect(text).not.toMatch(/without|counted/);
    else expect(text).toContain(words);
    expect(text).not.toMatch(/\b0 without/);
  });

  it("says Not recorded for the week's km when no leg carries a distance", async () => {
    const { container } = renderWith({ ...SUMMARY, weekKm: null });
    await screen.findByText("5 still open");
    const tile = container.querySelector("[data-metric=week-km]");
    expect(tile?.textContent).toContain("Not recorded");
  });

  it("tiles the share of km driven empty against the comparison window, and says what it left out (#668)", async () => {
    const { container } = renderWith(SUMMARY);
    const value = () => container.querySelector("[data-metric=empty-km] [data-slot=metric-value]")?.textContent;
    await vi.waitFor(() => expect(value()).toBe("18%"));
    expect(container.querySelector("[data-metric=empty-km]")?.textContent?.replace(/\s/g, " ")).toContain(
      "▲ 3 pts vs 1–9 Sept · 150 km without a load not counted",
    );
  });

  it("says the share is not recorded when no leg records its load, never 0 %", async () => {
    const usage = testUsage();
    const trips = usage.trips === null ? null : { ...usage.trips, period: { emptyKm: 0, loadedKm: 0, unknownLoadKm: 0 } };
    const { container } = renderWith(SUMMARY, { ...usage, trips });
    await vi.waitFor(() =>
      expect(container.querySelector("[data-metric=empty-km] [data-slot=metric-value]")?.textContent).toBe("Not recorded"),
    );
  });

  it("ranks revenue per km by route and names the routes it could not count", async () => {
    const { container } = renderWith(SUMMARY);
    await vi.waitFor(() => expect(container.querySelectorAll("[data-slot=ranked-bars-row]")).toHaveLength(2));
    const card = container.querySelector("[data-slot=revenue-per-km-by-route]") as HTMLElement;
    const rows = [...card.querySelectorAll("[data-slot=ranked-bars-row]")].map((row) => row.textContent ?? "");
    expect(rows[0]).toContain("Douala – Yaoundé");
    expect(rows[1]).toContain("Bafoussam – Douala");
    expect(rows[1]).toContain("1 activity without km");
    expect(card.textContent).toContain("Not counted, no km recorded: Douala – Kribi.");
    expect(card.textContent).toContain("2 other routes are not shown.");
    expect(card.textContent).toContain("FCFA per km. Km include empty returns.");
    expect(card.textContent).toContain("1 closed activity has no leg, so no route.");
  });

  it("leaves revenue per km out for a role that reads no vehicle money", async () => {
    const usage = testUsage();
    const trips = usage.trips === null ? null : { ...usage.trips, routes: usage.trips.routes.map((route) => ({ ...route, revenueMinor: null, revenuePerKmMinor: null })) };
    const { container } = renderWith(SUMMARY, { ...usage, money: null, trips, vehicles: usage.vehicles.map((vehicle) => ({ ...vehicle, money: null })) });
    await vi.waitFor(() => expect(container.querySelector("[data-metric=empty-km] [data-slot=metric-value]")?.textContent).toBe("18%"));
    expect(container.querySelector("[data-slot=revenue-per-km-by-route]")).toBeNull();
  });

  it("says once what the figures leave out, with no summary repeating the tiles", async () => {
    const { container } = renderWith({ ...SUMMARY, notice: { today: "2026-10-09", schedule: "MONDAY_AND_MONTH_START", scheduledOn: "2026-10-05", scheduledToday: null, changes: [] } });
    expect(await screen.findAllByText(/without fuel · /)).toHaveLength(1);
    expect(screen.queryByText(/missing data:/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show summary" })).toBeNull();
    expect(container.querySelectorAll("[data-slot=card-description]")).toHaveLength(0);
  });
});
