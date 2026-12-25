// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { exportedFile } from "../test/exported-file.js";
import { supplierType } from "../test/supplier.js";

const router = vi.hoisted(() => ({ search: {} as Record<string, unknown>, navigate: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  useSearch: () => router.search,
  useNavigate: () => router.navigate,
  Link: ({ to, search, children, ...props }: { to: string; search?: Record<string, string>; children?: ReactNode }) => (
    <a href={`${to}?${new URLSearchParams(search).toString()}`} {...props}>
      {children}
    </a>
  ),
}));

const { FinanceSuppliersScreen } = await import("./FinanceSuppliersScreen.js");

const sessionIdentity = { username: "awa", workspaceSlug: "sotrafret" };
const GARAGE = "11111111-1111-4111-8111-111111111111";
const asked: string[] = [];

const REPORT = {
  month: "2026-11",
  currency: "XAF",
  rows: [
    { supplier: { id: GARAGE, displayName: "Garage Tchinda", kind: "GARAGE", type: supplierType("GARAGE"), active: true }, amountMinor: 1_250_000, entryCount: 4 },
    { supplier: null, amountMinor: 85_000, entryCount: 2 },
  ],
  totalMinor: 1_335_000,
};

const me: MeContext = {
  workspaceId: "00000000-0000-4000-8000-000000000001",
  principalId: "00000000-0000-4000-8000-000000000002",
  principalType: "HUMAN",
  membershipId: "00000000-0000-4000-8000-000000000003",
  displayName: "Awa Njoya",
  workspaceName: "Sotrafret",
  role: "FINANCE",
  branchScope: "ALL",
  enabledModules: ["CORE", "FINANCE"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
};

function renderScreen() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MeCtx.Provider value={me}>
        <FinanceSuppliersScreen />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));

beforeEach(() => {
  asked.length = 0;
  router.search = { month: "2026-11" };
  router.navigate.mockClear();
  sessionStore.save({ ...sessionIdentity, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify(REPORT), { status: 200 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStore.logout(sessionIdentity);
  cleanup();
});

describe("Money › By supplier (#754)", () => {
  it("reads the month in the address and shows the server's rows in its order, in FCFA", async () => {
    renderScreen();
    const garage = (await screen.findByRole("link", { name: "Garage Tchinda" })).closest("tr")!;
    expect(asked).toEqual(["/v1/finance/supplier-spend?month=2026-11"]);
    expect(screen.getByRole("combobox", { name: /Month/ }).textContent).toContain("November 2026");
    expect(garage.textContent).toMatch(/1\s250\s000\sFCFA/);
    expect(within(garage).getByText("4 entries")).toBeTruthy();
    const names = screen.getAllByRole("link").map((link) => link.textContent);
    expect(names).toEqual(["Garage Tchinda", "Not on the supplier list"]);
  });

  it("exports the month's suppliers with counts and amounts as numbers", async () => {
    const user = renderScreen();
    await screen.findByRole("link", { name: "Garage Tchinda" });
    expect(await exportedFile(user)).toEqual({
      name: expect.stringMatching(/^spend-by-supplier-2026-11-\d{4}-\d{2}-\d{2}\.xlsx$/),
      headings: ["Supplier", "Type", "Entries", "Amount"],
      rows: [
        ["Garage Tchinda", "Garage", 4, 1_250_000],
        ["Not on the supplier list", null, 2, 85_000],
      ],
    });
  });

  it("labels the row of entries naming no supplier, and opens it with supplier=NONE", async () => {
    renderScreen();
    const none = await screen.findByRole("link", { name: "Not on the supplier list" });
    expect(none.getAttribute("href")).toBe(
      "/finance/entries?supplier=NONE&economicFrom=2026-11-01&economicTo=2026-11-30&status=LEDGER&direction=EXPENSE",
    );
    expect(none.closest("tr")!.textContent).toMatch(/85\s000\sFCFA/);
  });

  it("opens a supplier's entries of the month, posted, by its id", async () => {
    renderScreen();
    const garage = await screen.findByRole("link", { name: "Garage Tchinda" });
    expect(garage.getAttribute("href")).toBe(
      `/finance/entries?supplier=${GARAGE}&economicFrom=2026-11-01&economicTo=2026-11-30&status=LEDGER&direction=EXPENSE`,
    );
  });

  it("shows the server's total on its own line, not a sum made here", async () => {
    renderScreen();
    await screen.findByRole("link", { name: "Garage Tchinda" });
    const total = document.querySelector("[data-slot='supplier-spend-total']")!;
    expect(total.textContent).toContain("Total");
    expect(total.textContent).toMatch(/1\s335\s000\sFCFA/);
  });

  it("changes month from the toolbar, through the address", async () => {
    const user = renderScreen();
    await screen.findByRole("link", { name: "Garage Tchinda" });
    await user.click(screen.getByRole("combobox", { name: /Month/ }));
    await user.click(await screen.findByRole("option", { name: "October 2026" }));
    await waitFor(() =>
      expect(router.navigate).toHaveBeenCalledWith(expect.objectContaining({ search: { month: "2026-10" } })),
    );
  });
});
