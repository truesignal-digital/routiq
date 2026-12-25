// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PurchaseExpectedItem,
  Role,
  StockLedgerItem,
  StockLevel,
  StockLevelListResponse,
  StockOpenWorkItem,
  StockOpenWorkResponse,
  StockSummary,
} from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { exportedFile } from "../test/exported-file.js";
import type { BranchOption } from "../shell/branch-context.js";
import { DataTable } from "../components/data-table.js";
import { usePartColumns } from "./columns.js";
import { MovementsTable } from "./Movements.js";
import { OpenWork } from "./OpenWork.js";
import { StockOverview } from "./StockOverview.js";
import { useStockLevels } from "./useStockOverview.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    params,
    children,
    ...props
  }: {
    to: string;
    search?: Record<string, string>;
    params?: Record<string, string>;
    children?: ReactNode;
  }) => {
    const path = to.replace(/\$(\w+)/g, (_, name: string) => params?.[name] ?? "");
    return (
      <a href={search === undefined ? path : `${path}?${new URLSearchParams(search).toString()}`} {...props}>
        {children}
      </a>
    );
  },
  useNavigate: () => vi.fn(),
}));

const DLA = { id: "d1a00000-0000-4000-8000-000000000001", code: "DLA", name: "Douala" } as BranchOption;
const YDE = { id: "7de00000-0000-4000-8000-000000000002", code: "YDE", name: "Yaoundé" } as BranchOption;
const branches = vi.hoisted(() => ({ current: undefined as BranchOption | undefined }));
vi.mock("../shell/branch-context.js", async (original) => ({
  ...(await original<typeof import("../shell/branch-context.js")>()),
  useCurrentBranch: () => ({
    currentBranchId: branches.current?.id ?? "ALL",
    currentBranch: branches.current,
    options: [DLA, YDE],
    setCurrentBranchId: vi.fn(),
    status: "ready",
    locked: false,
  }),
}));

const text = (element: Element | null | undefined) => element?.textContent?.replace(/[\u00a0\u202f]/g, " ") ?? "";
const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`);
const tile = (id: string) => document.querySelector(`[data-metric="${id}"]`) as HTMLElement | null;
const tileValue = (id: string) => text(tile(id)?.querySelector('[data-slot="metric-value"]'));

const identity = { username: "stock-overview-test", workspaceSlug: "stock-overview-test" };
const TYRE = { id: "11111111-1111-4111-8111-111111111111", name: "Pneu 315/80" };
const FILTER = { id: "11111111-1111-4111-8111-111111111112", name: "Filtre à huile" };
const PERSON = { principalId: "99999999-9999-4999-8999-999999999999", displayName: "Hervé", scope: "WORKSPACE" as const };

const SUMMARY: StockSummary = {
  asOf: "2026-12-22T09:00:00.000Z",
  storeValueMinor: 2_010_000,
  currency: "XAF",
  partCount: 5,
  partsInStock: 5,
  negativeBalanceCount: 0,
  countsWaiting: 0,
  inTransit: { outgoingUnits: 0, incomingUnits: 0, outgoingItems: 0, incomingItems: 0, valueMinor: 0 },
  belowMinimum: { below: 0, withMinimum: 3, withoutMinimum: 2 },
};

function level(overrides: Partial<StockLevel>): StockLevel {
  return {
    ...TYRE,
    unit: "PIECE",
    category: null,
    minimumQuantity: 4,
    active: true,
    rowVersion: 1,
    quantity: 12,
    averageUnitCostMinor: 133_333,
    valueMinor: 1_600_000,
    negativeBalance: false,
    branches: [
      { id: DLA.id, name: "Douala", quantity: 8 },
      { id: YDE.id, name: "Yaoundé", quantity: 4 },
    ],
    inTransit: { outgoingUnits: 0, incomingUnits: 0 },
    minimumCheck: { companyQuantity: 12, below: false },
    ...overrides,
  };
}

function levels(...items: StockLevel[]): StockLevelListResponse {
  return { items, nextCursor: null, valueShown: true, total: null, minimumsChecked: true };
}

function movement(overrides: Partial<StockLedgerItem>): StockLedgerItem {
  return {
    id: "88888888-8888-4888-8888-888888888888",
    movementNumber: 2,
    kind: "ISSUE",
    opening: false,
    economicDate: "2026-12-22",
    quantity: -1,
    unitPriceMinor: null,
    valueMinor: -150_000,
    currency: "XAF",
    supplierId: null,
    supplierName: null,
    warrantyEndDate: null,
    flags: [],
    reversesMovementId: null,
    reversedByMovementId: null,
    location: { id: "44444444-4444-4444-8444-444444444444", name: "Magasin", branchId: DLA.id },
    asset: null,
    workOrder: null,
    returnedQuantity: 0,
    purchaseOrder: null,
    transferOrder: null,
    item: { ...TYRE, unit: "PIECE" },
    ...overrides,
  };
}

function work(overrides: Partial<StockOpenWorkItem>): StockOpenWorkItem {
  return {
    kind: "TRANSFER",
    id: "66666666-6666-4666-8666-666666666666",
    number: 4,
    step: "CONFIRM_ARRIVAL",
    waitingSince: "2026-12-22T08:00:00.000Z",
    branch: { id: YDE.id, name: "Yaoundé" },
    roles: ["TECHNICIAN", "ADMIN", "DIRECTOR"],
    canAct: false,
    handedOverBy: PERSON,
    count: null,
    order: null,
    transfer: {
      source: { id: DLA.id, name: "Douala" },
      destination: { id: YDE.id, name: "Yaoundé" },
      requestedUnits: 2,
      inTransitUnits: 2,
      itemCount: 1,
      onlyItem: { name: "Brake pads", unit: "SET", quantity: 2 },
    },
    ...overrides,
  };
}

function openWork(...items: StockOpenWorkItem[]): StockOpenWorkResponse {
  return { asOf: SUMMARY.asOf, kinds: ["COUNT", "PURCHASE_ORDER", "TRANSFER"], complete: true, items };
}

interface Served {
  summary?: Partial<StockSummary>;
  low?: StockLevelListResponse;
  expected?: PurchaseExpectedItem[];
  levels?: StockLevelListResponse;
  movements?: StockLedgerItem[];
  work?: StockOpenWorkResponse;
}

function open(
  served: Served = {},
  role: Role = "DIRECTOR",
  view: ReactNode = <StockOverview />,
  who: Partial<MeContext> = {},
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/v1/reference/asset-registration")) return Response.json({ assetClasses: [], branches: [DLA, YDE] });
    if (url.startsWith("/v1/purchase-orders/expected")) return Response.json({ items: served.expected ?? [], nextCursor: null });
    const body = url.startsWith("/v1/stock/summary")
      ? { ...SUMMARY, ...served.summary }
      : url.startsWith("/v1/stock/open-work")
        ? (served.work ?? openWork())
        : url.startsWith("/v1/stock/movements")
          ? { items: served.movements ?? [], nextCursor: null, valueShown: true }
          : url.includes("only=below_minimum")
            ? (served.low ?? levels())
            : (served.levels ?? levels(level({})));
    return new Response(JSON.stringify(body), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  const me = {
    role,
    principalId: "77777777-7777-4777-8777-777777777777",
    branchScope: "ALL",
    enabledModules: ["ASSETS", "MAINTENANCE", "INVENTORY", "PURCHASING"],
    ...who,
  } as unknown as MeContext;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MeCtx.Provider value={me}>{view}</MeCtx.Provider>
    </QueryClientProvider>,
  );
  return { urls: () => fetchMock.mock.calls.map(([url]) => String(url)) };
}

/** The Items list, as Stock › Items shows it. */
function Items({ about }: { about?: "quantity" }) {
  const query = useStockLevels();
  const page = query.data?.pages[0];
  const columns = usePartColumns(page?.valueShown ?? false, about, page?.items);
  return <DataTable columns={columns} data={page?.items ?? []} getRowId={(row) => row.id} emptyState={null} />;
}

describe("Stock Overview", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" }));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
    branches.current = undefined;
  });

  it("asks every read for the branch the shell shows", async () => {
    branches.current = DLA;
    const { urls } = open({ summary: { belowMinimum: { below: 1, withMinimum: 3, withoutMinimum: 2 } } });
    await waitFor(() => expect(urls()).toHaveLength(4));
    expect(urls().every((url) => url.includes(`branchId=${DLA.id}`))).toBe(true);
    // A minimum is the company's: the tile says so beside one branch's figures.
    expect(text(tile("below-minimum"))).toContain("all branches together");
  });

  it("asks for every branch when none is chosen", async () => {
    const { urls } = open();
    await waitFor(() => expect(tileValue("store-value")).toBe("2 010 000 FCFA"));
    expect(urls().some((url) => url.includes("branchId"))).toBe(false);
  });

  describe("low stock", () => {
    it("counts the items below their minimum and names them", async () => {
      const low = level({ ...FILTER, quantity: 9, minimumQuantity: 12, minimumCheck: { companyQuantity: 9, below: true } });
      open({
        summary: { belowMinimum: { below: 1, withMinimum: 3, withoutMinimum: 2 } },
        low: levels(low),
      });
      await waitFor(() => expect(tileValue("below-minimum")).toBe("1"));
      expect(tile("below-minimum")?.dataset.tone).toBe("warning");
      expect(within(tile("below-minimum")!).getByRole("link").getAttribute("href")).toBe("/stock/parts?show=low");
      const row = await waitFor(() => {
        const found = document.querySelectorAll('[data-slot="stock-running-out"] tbody tr');
        expect(found).toHaveLength(1);
        return found[0];
      });
      expect(text(row)).toContain("Filtre à huile");
      expect(text(row)).toContain("9");
      expect(text(row)).toContain("12");
      expect(screen.queryByRole("link", { name: /Show all/ })).toBeNull();
    });

    const oneLow = {
      summary: { belowMinimum: { below: 1, withMinimum: 3, withoutMinimum: 2 } },
      low: levels(
        level({
          ...FILTER,
          quantity: 9,
          minimumQuantity: 12,
          minimumCheck: { companyQuantity: 9, below: true },
          branches: [{ id: YDE.id, name: YDE.name, quantity: 9 }],
        }),
      ),
    };

    it("starts an order from the item's row, with the item and the only store that holds it filled in", async () => {
      open(oneLow);
      fireEvent.click(await screen.findByRole("button", { name: "Order Filtre à huile" }));
      const form = await screen.findByRole("dialog", { name: "New purchase order" });
      expect(within(form).getByRole<HTMLInputElement>("combobox", { name: /^Item/ }).value).toBe("Filtre à huile");
      expect(await within(form).findByRole("radio", { name: "Yaoundé", checked: true })).toBeTruthy();
    });

    const ORDER = { id: "5a000000-0000-4000-8000-000000000001", orderNumber: 42 };
    const coming = (over: Partial<PurchaseExpectedItem> = {}): PurchaseExpectedItem => ({
      itemId: FILTER.id,
      expectedQuantity: 4,
      toApproveQuantity: 0,
      orderCount: 1,
      order: ORDER,
      ...over,
    });

    it("says what is already coming, opens that order, and makes ordering more a second choice", async () => {
      open({ ...oneLow, expected: [coming()] });
      const link = await screen.findByRole("link", { name: "On order: 4" });
      expect(link.getAttribute("href")).toBe(`/stock/orders/${ORDER.id}`);
      expect(screen.queryByRole("button", { name: "Order Filtre à huile" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Order more Filtre à huile" }));
      const form = await screen.findByRole("dialog", { name: "New purchase order" });
      expect(await within(form).findByText(/^On order: 4, on PO-0042/)).toBeTruthy();
    });

    it("names no order when several expect the item, and leaves the other items alone", async () => {
      open({ ...oneLow, expected: [coming({ expectedQuantity: 9, orderCount: 2, order: null }), coming({ itemId: TYRE.id })] });
      await waitFor(() => expect(text(slot("stock-running-out"))).toContain("On order: 9 (2 orders)"));
      expect(screen.queryByRole("link", { name: /On order/ })).toBeNull();
      cleanup();
      open({ ...oneLow, expected: [coming({ itemId: TYRE.id })] });
      expect(await screen.findByRole("button", { name: "Order Filtre à huile" })).toBeTruthy();
      expect(screen.queryByText(/On order: /)).toBeNull();
    });

    it("tells what is ordered from what nobody approved yet, on screen and in the file", async () => {
      open({ ...oneLow, expected: [coming({ expectedQuantity: 10, toApproveQuantity: 6, orderCount: 2, order: null })] });
      await waitFor(() => expect(text(slot("stock-running-out"))).toContain("On order: 4 · To approve: 6 (2 orders)"));
      const file = await exportedFile(userEvent.setup());
      expect(file.name).toMatch(/^items-below-minimum-/);
      const row = Object.fromEntries(file.headings.map((heading, index) => [heading, file.rows[0]?.[index]]));
      expect(row).toMatchObject({ "On order": 4, "To approve": 6 });
      cleanup();
      open({ ...oneLow, expected: [coming({ toApproveQuantity: 4 })] });
      expect((await screen.findByRole("link", { name: "To approve: 4" })).getAttribute("href")).toBe(`/stock/orders/${ORDER.id}`);
      expect(text(slot("stock-running-out"))).not.toContain("On order: ");
    });

    it("exports every item below its minimum, not only the eight shown", async () => {
      const many = Array.from({ length: 9 }, (_, index) => level({ id: `i${index}`, name: `Item ${index}` }));
      open({ summary: { belowMinimum: { below: 9, withMinimum: 9, withoutMinimum: 0 } }, low: levels(...many) });
      await screen.findByText("Item 0");
      expect((await exportedFile(userEvent.setup())).rows).toHaveLength(9);
    });

    it("asks for nothing on order while nothing runs low", async () => {
      const { urls } = open({ expected: [coming()] });
      await waitFor(() => expect(text(slot("stock-running-out"))).toContain("Every item with a minimum has enough."));
      expect(urls().some((url) => url.includes("/purchase-orders/expected"))).toBe(false);
    });

    it.each([
      ["a role that may not order", "FINANCE", ["PURCHASING"]],
      ["a company without Purchasing", "DIRECTOR", []],
    ] as const)("offers no order to %s", async (_, role, modules) => {
      const { urls } = open({ ...oneLow, expected: [coming()] }, role, <StockOverview />, {
        enabledModules: ["ASSETS", "MAINTENANCE", "INVENTORY", ...modules],
      });
      await waitFor(() => expect(text(slot("stock-running-out"))).toContain("Filtre à huile"));
      expect(urls().some((url) => url.includes("/purchase-orders/expected"))).toBe(false);
      expect(text(slot("stock-running-out"))).not.toContain("On order");
      expect(screen.queryByRole("button", { name: /^Order/ })).toBeNull();
    });

    it("shows eight, then links to the whole list", async () => {
      const many = Array.from({ length: 9 }, (_, index) => level({ id: `i${index}`, name: `Item ${index}` }));
      open({ summary: { belowMinimum: { below: 9, withMinimum: 9, withoutMinimum: 0 } }, low: levels(...many) });
      const link = await screen.findByRole("link", { name: "Show all 9" });
      expect(link.getAttribute("href")).toBe("/stock/parts?show=low");
      await waitFor(() => expect(document.querySelectorAll('[data-slot="stock-running-out"] tbody tr')).toHaveLength(8));
    });

    it("reads zero when every item with a minimum has enough", async () => {
      open();
      await waitFor(() => expect(tileValue("below-minimum")).toBe("0"));
      expect(text(tile("below-minimum"))).toContain("of 3 items with a minimum");
      expect(text(slot("stock-running-out"))).toContain("Every item with a minimum has enough.");
    });

    it("claims no zero when no item has a minimum", async () => {
      open({ summary: { belowMinimum: { below: 0, withMinimum: 0, withoutMinimum: 5 } } });
      await waitFor(() => expect(text(slot("stock-running-out"))).toContain("No item has a minimum yet"));
      expect(tile("below-minimum")).toBeNull();
      expect(screen.getByRole("link", { name: "Choose an item" }).getAttribute("href")).toBe("/stock/parts");
    });

    it("says it is not checked for someone who sees only some stores", async () => {
      open({ summary: { belowMinimum: null } });
      await waitFor(() => expect(text(slot("stock-running-out"))).toContain("low stock is not checked here"));
      expect(tile("below-minimum")).toBeNull();
    });
  });

  it("marks only what is out of the ordinary in the list of items", async () => {
    open(
      {
        levels: levels(
          level({ id: "enough", name: "Enough item" }),
          level({ id: "low", name: "Low item", minimumCheck: { companyQuantity: 1, below: true } }),
          level({ id: "under", name: "Under item", quantity: -1, negativeBalance: true }),
          level({ id: "off", name: "Old item", active: false }),
        ),
      },
      "DIRECTOR",
      <Items />,
    );
    const rows = await waitFor(() => {
      const found = [...document.querySelectorAll("tbody tr")];
      expect(found).toHaveLength(4);
      return found;
    });
    expect(rows.map((row) => text(row.lastElementChild))).toEqual(["Active", "Below minimum", "Below zero", "Inactive"]);
  });

  it("gives no column to a minimum no item has, and says every item is active", async () => {
    open({ levels: levels(level({ minimumQuantity: null, minimumCheck: null })) }, "DIRECTOR", <Items />);
    await waitFor(() => expect(document.querySelectorAll("tbody tr")).toHaveLength(1));
    expect(screen.queryByRole("columnheader", { name: "Minimum" })).toBeNull();
    expect(text(document.querySelector("tbody tr")?.lastElementChild)).toBe("Active");
  });

  describe("in transit", () => {
    const moving = { inTransit: { outgoingUnits: 48, incomingUnits: 48, outgoingItems: 3, incomingItems: 3, valueMinor: 260_000 } };

    it("says what left the shelves under the store value, for the whole company", async () => {
      open({ summary: moving });
      const link = await screen.findByRole("link", { name: /^3 items in transit, 260.000.FCFA$/ });
      expect(link.getAttribute("href")).toBe("/stock/transfers?status=IN_TRANSIT");
      expect(tile("store-value")?.contains(link)).toBe(true);
    });

    it("tells one branch what it sent from what it expects", async () => {
      branches.current = YDE;
      open({ summary: { inTransit: { outgoingUnits: 0, incomingUnits: 40, outgoingItems: 0, incomingItems: 1, valueMinor: 0 } } });
      expect(await screen.findByRole("link", { name: "1 item on the way here" })).toBeTruthy();
    });

    it("tells Finance without a page they cannot open", async () => {
      open({ summary: moving }, "FINANCE");
      await waitFor(() => expect(text(tile("store-value"))).toContain("3 items in transit, 260 000 FCFA"));
      expect(screen.queryByRole("link", { name: /in transit/ })).toBeNull();
    });

    it("says nothing when nothing is moving", async () => {
      open();
      await waitFor(() => expect(tileValue("store-value")).toBe("2 010 000 FCFA"));
      expect(text(tile("store-value"))).not.toContain("transit");
    });
  });

  it("splits what an item holds by branch, with what is in transit beside it", async () => {
    open({ levels: levels(level({ quantity: 10, inTransit: { outgoingUnits: 2, incomingUnits: 2 } })) }, "DIRECTOR", <Items />);
    const row = await waitFor(() => {
      const found = document.querySelector("tbody tr");
      expect(text(found)).toContain("Pneu");
      return found;
    });
    expect(text(row)).toContain("Douala 8 · Yaoundé 4");
    expect(text(row?.querySelector('[data-slot="part-in-transit"]'))).toBe("2 in transit");
  });

  it("leads with the quantity on a phone, and keeps the value, the minimum and the stores under the name", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    open({ levels: levels(level({ quantity: 10, valueMinor: 1_300_000, inTransit: { outgoingUnits: 2, incomingUnits: 2 } })) }, "DIRECTOR", <Items about="quantity" />);
    const part = (name: string) => text(document.querySelector(`[data-slot="data-table-row-${name}"]`));
    await waitFor(() => expect(part("title")).toBe("Pneu 315/80"));
    expect(part("value")).toBe("10 on hand");
    expect(part("meta")).toMatch(/1 300 000 FCFA.*minimum 4 · 2 in transit.*Douala 8 · Yaoundé 4/);
  });

  describe("to do next", () => {
    it("keeps room for what waits before it is read, so the list under it does not jump", () => {
      open();
      expect((slot("stock-open-work") as HTMLElement).style.minHeight).toMatch(/^\d+px$/);
    });

    const rows = () => [...document.querySelectorAll('[data-slot="to-do-row"]')] as HTMLElement[];

    it("names the step, who takes it and who handed it over", async () => {
      open({
        work: openWork(
          work({
            kind: "PURCHASE_ORDER",
            id: "order",
            number: 1,
            step: "DECIDE_ORDER",
            branch: { id: DLA.id, name: "Douala" },
            roles: ["ADMIN", "DIRECTOR"],
            canAct: true,
            transfer: null,
            order: { supplierName: "Pneus Akwa", totalMinor: 1_200_000, currency: "XAF", orderedUnits: 12, receivedUnits: 0 },
          }),
          work({}),
        ),
      });
      await waitFor(() => expect(rows()).toHaveLength(2));
      const [order, transfer] = rows() as [HTMLElement, HTMLElement];
      expect(text(slot("open-work-summary"))).toBe("1 waits for you, 1 for someone else.");
      expect(text(order)).toContain("To approve");
      expect(text(order)).toContain("Pneus Akwa · 1 200 000 FCFA");
      expect(text(order)).not.toContain("Waiting for");
      expect(text(order)).toContain("Sent by Hervé");
      expect(within(order).getByRole("link", { name: "Approve or reject" }).getAttribute("href")).toBe("/stock/orders/order");
      // The director has the role and sees the branch, so the row says why it is not theirs.
      expect(text(transfer)).toContain("Douala to Yaoundé · Brake pads, 2 sets");
      expect(text(transfer)).toContain("Waiting for someone else");
      expect(within(transfer).getByRole("link", { name: "Open" })).toBeTruthy();
    });

    it("goes straight to the delivery form when an order can be received", async () => {
      const order = { supplierName: "Pneus Akwa", totalMinor: 1_200_000, currency: "XAF", orderedUnits: 12, receivedUnits: 0 } as const;
      const receive = { kind: "PURCHASE_ORDER", id: "order", step: "RECEIVE_ORDER", transfer: null, order } as const;
      open({ work: openWork(work({ ...receive, canAct: true })) });
      const link = await screen.findByRole("link", { name: "Receive" });
      expect(link.getAttribute("href")).toBe("/stock/orders/order?open=receive");
      cleanup();
      open({ work: openWork(work(receive)) });
      expect((await screen.findByRole("link", { name: "Open" })).getAttribute("href")).toBe("/stock/orders/order");
    });

    it("says the Director's own order waits for someone else, and that they may still decide it", async () => {
      open({
        work: openWork(
          work({
            kind: "PURCHASE_ORDER",
            id: "order",
            step: "DECIDE_ORDER",
            branch: { id: DLA.id, name: "Douala" },
            roles: ["ADMIN", "DIRECTOR"],
            handedOverBy: { ...PERSON, principalId: "77777777-7777-4777-8777-777777777777" },
            transfer: null,
            order: { supplierName: "Pneus Akwa", totalMinor: 1_200_000, currency: "XAF", orderedUnits: 12, receivedUnits: 0 },
          }),
        ),
      });
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(text(rows()[0]!)).toContain("You sent this order. Someone else can approve it, or you can.");
    });

    it("gives Finance the row without a page they cannot open", async () => {
      open({ work: { ...openWork(work({})), kinds: ["TRANSFER"] } }, "FINANCE");
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(text(rows()[0])).toContain("Waiting for: Technician, Administrator, or Director, Yaoundé");
      expect(within(rows()[0]!).queryByRole("link")).toBeNull();
      expect(slot("open-work-covers")).toBeNull();
      expect(slot("approval-paths")?.querySelectorAll("dt")).toHaveLength(1);
    });

    it("says nothing about transfers to a company with one branch", async () => {
      open({}, "DIRECTOR", undefined, { oneBranch: true });
      await waitFor(() => expect(slot("approval-paths")?.querySelectorAll("dt")).toHaveLength(2));
      expect(text(slot("approval-paths"))).not.toContain("Transfer");
    });

    it("says a count whose stock moved can only be counted again", async () => {
      open({
        work: openWork(
          work({
            kind: "COUNT",
            number: null,
            step: "RECOUNT",
            canAct: true,
            transfer: null,
            count: { item: { ...TYRE, unit: "PIECE" }, countedQuantity: 2, systemQuantity: 3 },
          }),
        ),
      });
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(text(rows()[0])).toContain("Count of Pneu 315/80");
      expect(text(rows()[0])).toContain("2 counted, 3 in the system");
      expect(text(rows()[0])).toContain("The stock moved since this count.");
      expect(within(rows()[0]!).getByRole("link", { name: "Reject and recount" }).getAttribute("href")).toBe(
        "/stock/counts?status=RECOUNT&decide=66666666-6666-4666-8666-666666666666",
      );
    });

    it("is one line that opens the viewer's own steps where the page is about something else", async () => {
      open({ work: openWork(work({ id: "mine", number: 2, canAct: true }), work({})) }, "TECHNICIAN", <OpenWork onlyMine />);
      await waitFor(() => expect(text(slot("open-work-summary"))).toBe("1 waits for you, 1 for someone else."));
      expect(rows()).toHaveLength(0);
      fireEvent.click(screen.getByRole("button", { name: "Show" }));
      expect(rows()).toHaveLength(1);
      expect(text(rows()[0])).toContain("TO-0002");
      expect(text(slot("open-work-summary"))).toBe("1 waits for you, 1 for someone else.");
      fireEvent.click(screen.getByRole("button", { name: "Show all 2" }));
      expect(rows()).toHaveLength(2);
    });

    it("never claims nothing waits when only other people have a step to take", async () => {
      open({ work: openWork(work({})) }, "TECHNICIAN", <OpenWork onlyMine />);
      await waitFor(() => expect(text(slot("open-work-summary"))).toBe("Nothing waits for you, 1 for someone else."));
      expect(rows()).toHaveLength(0);
      expect(screen.queryByText("Nothing is waiting in your stores.")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show" }));
      expect(rows()).toHaveLength(0);
      expect(screen.getByRole("button", { name: "Show it" })).toBeTruthy();
    });

    it("counts only the viewer's own when nobody else has a step to take", async () => {
      open({ work: openWork(work({ canAct: true })) });
      await waitFor(() => expect(text(slot("open-work-summary"))).toBe("1 waits for you."));
    });

    it("shows five, then every one on demand", async () => {
      open({ work: openWork(...Array.from({ length: 7 }, (_, index) => work({ id: `t${index}`, number: index + 1 }))) });
      await waitFor(() => expect(rows()).toHaveLength(5));
      fireEvent.click(screen.getByRole("button", { name: "Show all 7" }));
      expect(rows()).toHaveLength(7);
    });

    it("says when nothing waits, and when the list is not complete", async () => {
      open({ work: { ...openWork(), complete: false } });
      expect(await screen.findByText("Nothing is waiting in your stores.")).toBeTruthy();
      expect(text(slot("open-work-covers"))).toContain("There are more");
    });
  });

  it("links each movement to the record that explains it", async () => {
    const VEHICLE = { id: "22222222-2222-4222-8222-222222222222", assetCode: "VH003", registrationNumber: null };
    const linkTo = (name: string) => screen.getAllByRole("link", { name })[0]?.getAttribute("href");
    const rows = [
      movement({ id: "m1", asset: VEHICLE }),
      movement({ id: "m2", asset: VEHICLE, workOrder: { id: "wo", number: 7 } }),
      movement({
        id: "m3",
        kind: "ADJUSTMENT",
        count: {
          id: "c1",
          countedQuantity: 2,
          systemQuantity: 3,
          reasonCode: null,
          reasonText: null,
          countedBy: PERSON,
          approvedBy: PERSON,
        },
      }),
      movement({ id: "m4", kind: "TRANSFER_OUT", quantity: -2, transferOrder: { id: "tr", transferNumber: 1 } }),
      movement({
        id: "m5",
        kind: "RECEIPT",
        quantity: 6,
        supplierName: "Pneus Akwa",
        purchaseOrder: { id: "po", orderNumber: 1 },
      }),
    ];
    open({}, "DIRECTOR", <MovementsTable rows={rows} valueShown emptyState={null} exportAs="not-a-list" />);
    await waitFor(() => expect(document.querySelectorAll("tbody tr")).toHaveLength(5));
    expect(linkTo("VH003")).toBe(`/assets/${VEHICLE.id}`);
    expect(linkTo("VH003 · WO-0007")).toBe(`/assets/${VEHICLE.id}/maintenance?panel=work_order%3Awo`);
    expect(linkTo("2 counted, 3 in the system")).toBe("/stock/counts?status=APPROVED");
    expect(linkTo("TO-0001")).toBe("/stock/transfers/tr");
    expect(linkTo("PO-0001 · Pneus Akwa")).toBe("/stock/orders/po");
  });
});
