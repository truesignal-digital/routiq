// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StockLedgerItem, StockLevel, StockLevelListResponse, StockSummary } from "@routiq/contracts";
import { sessionStore } from "../auth/store.js";
import { DataTable } from "../components/data-table.js";
import { MeCtx, type MeContext } from "../auth/me.js";
import { i18n } from "../i18n/index.js";
import { usePartColumns } from "./columns.js";
import { MovementsTab } from "./Movements.js";
import { StockOverview } from "./StockOverview.js";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, search, children, ...props }: { to: string; search?: Record<string, string>; children?: ReactNode }) => (
    <a href={search === undefined ? to : `${to}?${new URLSearchParams(search).toString()}`} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => navigate,
}));

/** Text with the grouping and unit spaces (no-break, narrow no-break) as plain spaces. */
const text = (element: Element | null | undefined) => element?.textContent?.replace(/[\u00a0\u202f]/g, " ") ?? "";

const identity = { username: "stock-value-test", workspaceSlug: "stock-value-test" };

/** Nothing between stores, no minimum set. */
const QUIET = {
  asOf: "2026-12-22T09:00:00.000Z",
  inTransit: { outgoingUnits: 0, incomingUnits: 0, valueMinor: 0 },
  belowMinimum: null,
} satisfies Partial<StockSummary>;

function level(overrides: Partial<StockLevel>): StockLevel {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Filtre à huile",
    unit: "PIECE",
    category: null,
    minimumQuantity: null,
    active: true,
    rowVersion: 1,
    quantity: 6,
    averageUnitCostMinor: 5_000,
    valueMinor: 30_000,
    negativeBalance: false,
    branches: [],
    inTransit: { outgoingUnits: 0, incomingUnits: 0 },
    minimumCheck: null,
    ...overrides,
  };
}

function movement(overrides: Partial<StockLedgerItem>): StockLedgerItem {
  return {
    id: "88888888-8888-4888-8888-888888888888",
    movementNumber: 2,
    kind: "ISSUE",
    opening: false,
    economicDate: "2026-12-14",
    quantity: -4,
    unitPriceMinor: null,
    valueMinor: -20_000,
    currency: "XAF",
    supplierId: null,
    supplierName: null,
    warrantyEndDate: null,
    flags: [],
    reversesMovementId: null,
    reversedByMovementId: null,
    location: { id: "44444444-4444-4444-8444-444444444444", name: "Magasin principal", branchId: "55555555-5555-4555-8555-555555555555" },
    asset: { id: "22222222-2222-4222-8222-222222222222", assetCode: "LT-101", registrationNumber: null },
    workOrder: null,
    returnedQuantity: 0,
    purchaseOrder: null,
    transferOrder: null,
    item: { id: "11111111-1111-4111-8111-111111111111", name: "Filtre à huile", unit: "PIECE" },
    ...overrides,
  };
}

function serve(routes: Record<string, unknown>) {
  const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
    const href = String(url);
    const match = Object.keys(routes).find((prefix) => href.startsWith(prefix));
    return new Response(JSON.stringify(match === undefined ? {} : routes[match]), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function wrap(node: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>,
  );
}

function PartsList({ rows, valueShown }: { rows: StockLevel[]; valueShown: boolean }) {
  const columns = usePartColumns(valueShown);
  return <DataTable columns={columns} data={rows} getRowId={(row) => row.id} />;
}

describe("Stock value (#760)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" }));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
  });

  it("shows the store value, the items in stock and the items below zero on the Overview", async () => {
    serve({
      "/v1/stock/summary": {
        storeValueMinor: 30_000,
        currency: "XAF",
        partCount: 4,
        partsInStock: 1,
        negativeBalanceCount: 1,
        countsWaiting: 2,
        ...QUIET,
      } satisfies StockSummary,
    });
    wrap(<StockOverview />);
    const tile = await waitFor(() => {
      const found = document.querySelector('[data-metric="store-value"]');
      expect(text(found?.querySelector('[data-slot="metric-value"]'))).toBe("30 000 FCFA");
      return found as HTMLElement;
    });
    expect(within(tile).getByText("Includes 1 item below zero")).toBeTruthy();
    const negative = document.querySelector('[data-metric="negative"]') as HTMLElement;
    expect(negative.dataset.tone).toBe("warning");
    expect(within(negative).getByRole("link", { name: "Negative balance" }).getAttribute("href")).toBe(
      "/stock/parts?show=negative",
    );
    expect(within(document.querySelector('[data-metric="parts"]') as HTMLElement).getByText("of 4 items in the catalogue")).toBeTruthy();
    // Counts waiting (#759) open Stock › Counts.
    const waiting = document.querySelector('[data-metric="counts-waiting"]') as HTMLElement;
    expect(text(waiting.querySelector('[data-slot="metric-value"]'))).toBe("2");
    expect(waiting.dataset.tone).toBe("warning");
    expect(within(waiting).getByRole("link", { name: "Counts waiting" }).getAttribute("href")).toBe("/stock/counts");
  });

  it("shows no counts-waiting tile to a role that does not read counts", async () => {
    serve({
      "/v1/stock/summary": {
        storeValueMinor: 0,
        currency: "XAF",
        partCount: 0,
        partsInStock: 0,
        negativeBalanceCount: 0,
        countsWaiting: null,
        ...QUIET,
      } satisfies StockSummary,
    });
    wrap(<StockOverview />);
    await waitFor(() =>
      expect(text(document.querySelector('[data-metric="store-value"] [data-slot="metric-value"]'))).toBe("0 FCFA"),
    );
    expect(document.querySelector('[data-metric="counts-waiting"]')).toBeNull();
  });

  it("lists quantity, average price and value per item, and flags an item below zero", () => {
    wrap(
      <PartsList
        valueShown
        rows={[level({}), level({ id: "2", name: "Balais", quantity: -2, averageUnitCostMinor: 1_000, valueMinor: -2_000, negativeBalance: true })]}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "On hand" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Average price" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Value" })).toBeTruthy();
    const filters = screen.getByText("Filtre à huile").closest("tr") as HTMLElement;
    expect(text(filters)).toContain("5 000 FCFA");
    expect(text(filters)).toContain("30 000 FCFA");
    const wipers = screen.getByText("Balais").closest("tr") as HTMLElement;
    expect(within(wipers).getByText("Below zero")).toBeTruthy();
  });

  it("gives the Technicien quantities with no price or value column", () => {
    wrap(<PartsList valueShown={false} rows={[level({ averageUnitCostMinor: null, valueMinor: null })]} />);
    expect(screen.getByRole("columnheader", { name: "On hand" })).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "Average price" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Value" })).toBeNull();
    expect(screen.queryByText(/FCFA/)).toBeNull();
  });

  it("lists every movement with its item, signed quantity and value, and filters by kind", async () => {
    const fetchMock = serve({
      "/v1/stock/movements": {
        items: [
          movement({}),
          movement({ id: "9", movementNumber: 1, kind: "RECEIPT", quantity: 10, unitPriceMinor: 5_000, valueMinor: 50_000, asset: null, supplierName: "Garage Akwa" }),
        ],
        nextCursor: null,
        valueShown: true,
      },
    });
    const onKindChange = vi.fn();
    wrap(<MovementsTab kind="ALL" onKindChange={onKindChange} />);
    expect(await screen.findByText("Garage Akwa")).toBeTruthy();
    expect(screen.getByText("LT-101")).toBeTruthy();
    expect(screen.getByText("−4")).toBeTruthy();
    expect(screen.getByText("+10")).toBeTruthy();
    const table = text(document.querySelector("table"));
    expect(table).toContain("−20 000 FCFA");
    expect(table).toContain("+50 000 FCFA");
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/v1/stock/movements")).toBe(true);
    screen.getByRole("radio", { name: "Taken out" }).click();
    expect(onKindChange).toHaveBeenCalledWith("ISSUE");
  });

  it("names the transfer a movement belongs to, and opens it", async () => {
    const transferOrder = { id: "55555555-5555-4555-8555-555555555555", transferNumber: 4 };
    serve({
      "/v1/stock/movements": {
        items: [movement({ kind: "TRANSFER_IN", quantity: 3, valueMinor: 15_000, asset: null, transferOrder })],
        nextCursor: null,
        valueShown: true,
      },
    });
    wrap(
      <MeCtx.Provider value={{ role: "TECHNICIAN" } as MeContext}>
        <MovementsTab kind="ALL" onKindChange={vi.fn()} />
      </MeCtx.Provider>,
    );
    expect(await screen.findByText("TO-0004")).toBeTruthy();
    expect(screen.getByText("Transfer received")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Filtre à huile" }));
    expect(navigate).toHaveBeenCalledWith({ to: `/stock/transfers/${transferOrder.id}` });
    expect(screen.getByRole("link", { name: "TO-0004" }).getAttribute("href")).toBe(`/stock/transfers/${transferOrder.id}`);
  });

  it("asks the read for one kind when the address names it", async () => {
    const fetchMock = serve({ "/v1/stock/movements": { items: [], nextCursor: null, valueShown: false } satisfies Partial<StockLevelListResponse> });
    wrap(<MovementsTab kind="RETURN" onKindChange={vi.fn()} />);
    expect(await screen.findByText("No movements yet.")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/v1/stock/movements?kind=RETURN")).toBe(true);
  });
});
