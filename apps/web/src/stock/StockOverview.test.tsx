// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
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
import type { BranchOption } from "../shell/branch-context.js";
import { OpenWork } from "./OpenWork.js";
import { StockOverview } from "./StockOverview.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, search, children, ...props }: { to: string; search?: Record<string, string>; children?: ReactNode }) => (
    <a href={search === undefined ? to : `${to}?${new URLSearchParams(search).toString()}`} {...props}>
      {children}
    </a>
  ),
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
  inTransit: { outgoingUnits: 0, incomingUnits: 0, valueMinor: 0 },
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

  it("asks every read for the branch the shell shows, and names it", async () => {
    branches.current = DLA;
    const { urls } = open({ summary: { belowMinimum: { below: 1, withMinimum: 3, withoutMinimum: 2 } } });
    await waitFor(() => expect(text(slot("overview-scope"))).toContain("Douala · as of"));
    await waitFor(() => expect(urls()).toHaveLength(5));
    expect(urls().every((url) => url.includes(`branchId=${DLA.id}`))).toBe(true);
    // A minimum is the company's: the tile says so beside one branch's figures.
    expect(text(tile("below-minimum"))).toContain("all branches together");
  });

  it("asks for every branch when none is chosen, and says so", async () => {
    const { urls } = open();
    await waitFor(() => expect(text(slot("overview-scope"))).toContain("All my branches"));
    expect(urls().some((url) => url.includes("branchId"))).toBe(false);
  });

  describe("low stock", () => {
    it("counts the items below their minimum and lists them first", async () => {
      const low = level({ ...FILTER, quantity: 9, minimumQuantity: 12, minimumCheck: { companyQuantity: 9, below: true } });
      open({
        summary: { belowMinimum: { below: 1, withMinimum: 3, withoutMinimum: 2 } },
        low: levels(low),
        levels: levels(level({ id: "a", name: "Batterie" }), low, level({})),
      });
      await waitFor(() => expect(tileValue("below-minimum")).toBe("1"));
      expect(tile("below-minimum")?.dataset.tone).toBe("warning");
      expect(within(tile("below-minimum")!).getByRole("link").getAttribute("href")).toBe("/stock/parts?show=low");
      const rows = await waitFor(() => {
        const found = [...document.querySelectorAll('[data-slot="stock-balances"] tbody tr')];
        expect(found).toHaveLength(3);
        return found;
      });
      expect(text(rows[0])).toContain("Filtre à huile");
      expect(text(rows[0])).toContain("Below minimum");
      expect(text(rows[1])).not.toContain("Below minimum");
    });

    it("reads zero when every item with a minimum has enough", async () => {
      open();
      await waitFor(() => expect(tileValue("below-minimum")).toBe("0"));
      expect(text(tile("below-minimum"))).toContain("of 3 items with a minimum");
    });

    it("claims no zero when no item has a minimum", async () => {
      open({ summary: { belowMinimum: { below: 0, withMinimum: 0, withoutMinimum: 5 } } });
      await waitFor(() => expect(text(tile("below-minimum"))).toContain("No item has a minimum yet"));
      expect(tileValue("below-minimum")).not.toContain("0");
    });

    it("says it is not checked for someone who sees only some stores", async () => {
      open({ summary: { belowMinimum: null } });
      await waitFor(() => expect(text(slot("stock-balances"))).toContain("low stock is not checked here"));
      expect(tile("below-minimum")).toBeNull();
    });
  });

  it("says whether an item is enough, has no minimum, or was not compared, and never that it is only in use", async () => {
    open({
      levels: levels(
        level({ id: "enough", name: "Enough item", minimumQuantity: 4, minimumCheck: { companyQuantity: 12, below: false } }),
        level({ id: "none", name: "No minimum item", minimumQuantity: null, minimumCheck: null }),
        level({ id: "unchecked", name: "Unchecked item", minimumQuantity: 4, minimumCheck: null }),
        level({ id: "empty", name: "Empty item", quantity: 0, branches: [], minimumQuantity: null, minimumCheck: null }),
      ),
    });
    const rows = await waitFor(() => {
      const found = [...document.querySelectorAll('[data-slot="stock-balances"] tbody tr')];
      expect(found).toHaveLength(4);
      return found;
    });
    expect(text(rows[3]?.lastElementChild)).toBe("None on hand");
    expect(text(rows[0])).toContain("Enough");
    expect(text(rows[1])).toContain("No minimum set");
    expect(text(rows[2])).toContain("Minimum is for all stores");
    expect(text(slot("stock-balances"))).not.toContain("Active");
  });

  describe("in transit", () => {
    const moving = { inTransit: { outgoingUnits: 2, incomingUnits: 2, valueMinor: 260_000 } };

    it("explains the value that left the shelves, for the whole company", async () => {
      open({ summary: moving });
      await waitFor(() => expect(text(slot("stock-in-transit"))).toContain("2 units worth 260 000 FCFA are in transit"));
      expect(text(slot("stock-in-transit"))).toContain("not in the store value");
      expect(screen.getByRole("link", { name: "See the transfers" }).getAttribute("href")).toBe(
        "/stock/transfers?status=IN_TRANSIT",
      );
    });

    it("tells one branch what it sent from what it expects", async () => {
      branches.current = YDE;
      open({ summary: { inTransit: { outgoingUnits: 0, incomingUnits: 2, valueMinor: 0 } } });
      await waitFor(() => expect(text(slot("stock-in-transit"))).toContain("2 units are on their way to Yaoundé"));
      expect(text(slot("stock-in-transit"))).not.toContain("FCFA");
    });

    it("says nothing when nothing is moving", async () => {
      open();
      await waitFor(() => expect(tileValue("store-value")).toBe("2 010 000 FCFA"));
      expect(slot("stock-in-transit")).toBeNull();
    });
  });

  it("splits what an item holds by branch, with what is in transit beside it", async () => {
    open({ levels: levels(level({ quantity: 10, inTransit: { outgoingUnits: 2, incomingUnits: 2 } })) });
    const row = await waitFor(() => {
      const found = document.querySelector('[data-slot="stock-balances"] tbody tr');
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
    open({ levels: levels(level({ quantity: 10, valueMinor: 1_300_000, inTransit: { outgoingUnits: 2, incomingUnits: 2 } })) });
    const part = (name: string) => text(slot("stock-balances")?.querySelector(`[data-slot="data-table-row-${name}"]`));
    await waitFor(() => expect(part("title")).toBe("Pneu 315/80"));
    expect(part("value")).toBe("10 on hand");
    expect(part("status")).toBe("Enough");
    expect(part("meta")).toMatch(/1 300 000 FCFA.*minimum 4 · 2 in transit.*Douala 8 · Yaoundé 4/);
  });

  describe("to do next", () => {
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
      expect(text(order)).toContain("Waiting for approval");
      expect(text(order)).toContain("Pneus Akwa · 1 200 000 FCFA");
      expect(text(order)).toContain("Next: approve or reject the order.");
      expect(text(order)).toContain("You can do it (Administrator or Director, Douala)");
      expect(text(order)).toContain("Sent by Hervé");
      expect(within(order).getByRole("link", { name: "Approve or reject" }).getAttribute("href")).toBe("/stock/orders/order");
      // The director has the role and sees the branch, so the row says why it is not theirs.
      expect(text(transfer)).toContain("Douala to Yaoundé · 2 units");
      expect(text(transfer)).toContain("you did an earlier step");
      expect(within(transfer).getByRole("link", { name: "Open" })).toBeTruthy();
    });

    it("gives Finance the row without a page they cannot open", async () => {
      open({ work: { ...openWork(work({})), kinds: ["TRANSFER"] } }, "FINANCE");
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(text(rows()[0])).toContain("Waiting for: Technician, Administrator, or Director, Yaoundé");
      expect(within(rows()[0]!).queryByRole("link")).toBeNull();
      expect(text(slot("open-work-covers"))).toBe("This list covers transfers.");
      expect(slot("approval-paths")?.querySelectorAll("dt")).toHaveLength(1);
    });

    it("says nothing about transfers to a company with one branch", async () => {
      open({}, "DIRECTOR", undefined, { oneBranch: true });
      await waitFor(() => expect(text(slot("open-work-covers"))).toBe("This list covers counts and purchase orders."));
      expect(slot("approval-paths")?.querySelectorAll("dt")).toHaveLength(2);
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
      expect(text(rows()[0])).toContain("2 counted, 3 in the system at the count");
      expect(text(rows()[0])).toContain("can no longer be approved");
      expect(within(rows()[0]!).getByRole("link", { name: "Reject and recount" }).getAttribute("href")).toBe("/stock/counts");
    });

    it("starts with the viewer's own steps where the page is about something else", async () => {
      open({ work: openWork(work({ id: "mine", number: 2, canAct: true }), work({})) }, "TECHNICIAN", <OpenWork onlyMine />);
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(text(rows()[0])).toContain("TO-0002");
      expect(text(slot("open-work-summary"))).toBe("1 waits for you, 1 for someone else.");
      fireEvent.click(screen.getByRole("button", { name: "Show all 2" }));
      expect(rows()).toHaveLength(2);
    });

    it("never claims nothing waits when only other people have a step to take", async () => {
      open({ work: openWork(work({})) }, "TECHNICIAN", <OpenWork onlyMine />);
      await waitFor(() => expect(text(slot("open-work-summary"))).toBe("Nothing waits for you, 1 for someone else."));
      expect(rows()).toHaveLength(0);
      expect(screen.queryByText("Nothing is waiting for anyone.")).toBeNull();
      expect(screen.getByRole("button", { name: "Show all 1" })).toBeTruthy();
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
      expect(await screen.findByText("Nothing is waiting for anyone.")).toBeTruthy();
      expect(text(slot("open-work-covers"))).toContain("there are more");
    });
  });

  describe("latest changes", () => {
    const VEHICLE = { id: "22222222-2222-4222-8222-222222222222", assetCode: "VH003", registrationNumber: null };
    const changes = () => slot("stock-latest-changes") as HTMLElement;
    const linkTo = (name: string) => within(changes()).getAllByRole("link", { name })[0]?.getAttribute("href");

    it("links each change to the record that explains it", async () => {
      open({
        movements: [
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
        ],
      });
      await waitFor(() => expect(changes().querySelectorAll("tbody tr")).toHaveLength(5));
      expect(linkTo("VH003")).toBe(`/assets/${VEHICLE.id}`);
      expect(linkTo("VH003 · WO-0007")).toBe(`/assets/${VEHICLE.id}/maintenance?panel=work_order%3Awo`);
      expect(linkTo("2 counted, 3 in the system")).toBe("/stock/counts?status=APPROVED");
      expect(linkTo("TO-0001")).toBe("/stock/transfers/tr");
      expect(linkTo("PO-0001 · Pneus Akwa")).toBe("/stock/orders/po");
      expect(text(changes())).toContain("Douala");
    });

    it("shows the six newest and links to the rest", async () => {
      open({ movements: Array.from({ length: 9 }, (_, index) => movement({ id: `m${index}` })) });
      await waitFor(() => expect(changes().querySelectorAll("tbody tr")).toHaveLength(6));
      expect(linkTo("All movements")).toBe("/stock/movements");
    });
  });
});
