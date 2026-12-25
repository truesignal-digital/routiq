// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwedItem, OwedResponse } from "@routiq/contracts";
import { MeCtx } from "@/auth/me.js";
import { sessionStore } from "@/auth/store.js";
import { i18n } from "@/i18n/index.js";
import { applyNavigate, currentSearch, resetSearch, useTestSearch } from "@/test-router.js";
import { exportedFile } from "@/test/exported-file.js";
import { makeDetail, makeOwed, SETTLEMENT_ID } from "@/test/settlements.js";
import { OwedList } from "./OwedList.js";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => applyNavigate,
  useSearch: () => useTestSearch(),
}));

const session = { username: "clarisse", workspaceSlug: "ngwa" };
const plain = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");
const herve = makeOwed();
const garage = makeOwed({
  settlementId: "77777777-7777-4777-8777-777777777778",
  paidBy: "NOT_PAID",
  party: { kind: "NAME", name: "Garage Akwa" },
  paidMinor: 20_000,
  owed: { kind: "PAY", amountMinor: 15_000 },
  canPay: false,
});
const TOTALS: OwedResponse["totals"] = [
  { kind: "GIVE", currency: "XAF", count: 1, amountMinor: 35_000 },
  { kind: "PAY", currency: "XAF", count: 1, amountMinor: 15_000 },
];

let items: OwedItem[];
let asked: URL[];
beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));
beforeEach(() => {
  items = [herve, garage];
  asked = [];
  resetSearch();
  sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal("fetch", async (path: string) => {
    const url = new URL(path, "http://test");
    asked.push(url);
    if (url.pathname === `/v1/finance/owed/${SETTLEMENT_ID}`) return Response.json(makeDetail());
    if (url.pathname !== "/v1/finance/owed") return new Response("{}", { status: 503 });
    const kind = url.searchParams.get("kind");
    const kept = items.filter((item) => kind === null || item.owed.kind === kind);
    return Response.json({ items: kept, nextCursor: null, totals: TOTALS.filter((row) => kept.some((item) => item.owed.kind === row.kind)) });
  });
});
afterEach(() => {
  cleanup();
  sessionStore.logout(session);
  vi.unstubAllGlobals();
});

function show() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={{ role: "CASHIER", timezone: "Africa/Douala", enabledModules: ["CORE", "FINANCE"] } as never}>
        <OwedList />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const rows = () => within(screen.getByRole("table")).getAllByRole("row").slice(1).map((row) => plain(row.textContent));

describe("To settle (#891)", () => {
  it("shows each person and garage with what is left and what it was for", async () => {
    show();
    await screen.findByText("Garage Akwa");
    expect(rows()[0]).toMatch(/Hervé.*To give.*VH003 · Freins avant.*35.000 FCFA/);
    expect(rows()[1]).toMatch(/Garage Akwa.*To pay.*20.000 FCFA.*15.000 FCFA/);
  });

  it("filters by a tile and keeps the other tiles' sums", async () => {
    const user = show();
    await screen.findByText("Garage Akwa");
    await user.click(screen.getByRole("button", { name: /To pay/ }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(currentSearch()).toMatchObject({ kind: "PAY" });
    expect(screen.getByRole("button", { name: /To give/ })).toBeTruthy();
  });

  it("offers the payment only on a row the reader may pay, and opens it", async () => {
    const user = show();
    await screen.findByText("Garage Akwa");
    const [first, second] = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    await user.click(within(second!).getAllByRole("button").at(-1)!);
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Open the expense"]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
    await user.click(within(first!).getAllByRole("button").at(-1)!);
    await user.click(await screen.findByRole("menuitem", { name: /^Give 35.000.FCFA to Hervé$/ }));
    expect(currentSearch()).toMatchObject({ pay: SETTLEMENT_ID });
    expect(await screen.findByRole("button", { name: "Cash given" })).toBeTruthy();
  });

  it("adds up on the row and in the file when the person has money to give back", async () => {
    // Given 50 000 for a repair that cost 37 000: 13 000 comes back.
    items = [
      makeOwed({ paidBy: "CASH_DESK", cashGivenMinor: 50_000, costMinor: 37_000, owed: { kind: "TAKE_BACK", amountMinor: 13_000 } }),
    ];
    const user = show();
    await screen.findByText("Hervé");
    expect(rows()[0]).toMatch(/To take back from staff.*37.000 FCFA.*50.000 FCFA.*13.000 FCFA/);
    expect((await exportedFile(user)).rows[0]!.slice(-3)).toEqual([37_000, 50_000, 13_000]);
  });

  it("opens a row in the side panel, with the payment as its button", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: "Hervé" }));
    const panel = await screen.findByRole("dialog");
    await user.click(within(panel).getByRole("button", { name: /^Give 35.000.FCFA$/ }));
    expect(currentSearch()).toMatchObject({ pay: SETTLEMENT_ID });
    expect(await screen.findByRole("button", { name: "Cash given" })).toBeTruthy();
  });

  it("says nobody owes anything when the list is empty", async () => {
    items = [];
    show();
    expect(await screen.findByText("Nothing to settle. Nobody owes anything.")).toBeTruthy();
  });

  it("exports the amounts as numbers, with the vehicle and the repair", async () => {
    const user = show();
    await screen.findByText("Garage Akwa");
    const file = await exportedFile(user);
    expect(file.headings).toEqual(["Who", "What to do", "Vehicle", "Work order", "For", "Since", "Cost", "Already paid out", "Left"]);
    expect(file.rows[1]).toEqual([
      "Garage Akwa", "To pay garages", "VH003", "WO-0007", "Freins avant", expect.any(Date), 35_000, 20_000, 15_000,
    ]);
  });
});
