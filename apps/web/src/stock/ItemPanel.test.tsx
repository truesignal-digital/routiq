// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InventoryItemDetail, PurchaseExpectedItem, Role, StockMovementListItem } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import type { BranchOption } from "../shell/branch-context.js";
import { ItemPanel } from "./ItemPanel.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search: _search,
    params,
    children,
    ...props
  }: {
    to: string;
    search?: unknown;
    params?: Record<string, string>;
    children?: ReactNode;
  }) => (
    <a href={to.replace(/\$(\w+)/g, (_, name: string) => params?.[name] ?? "")} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
}));

const DLA: BranchOption = { id: "55555555-5555-4555-8555-555555555555", code: "DLA", name: "Douala" };
const YDE: BranchOption = { id: "66666666-6666-4666-8666-666666666666", code: "YDE", name: "Yaoundé" };
const branches = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("../shell/branch-context.js", async (original) => ({
  ...(await original<object>()),
  useCurrentBranch: () => ({
    currentBranch: branches.current,
    options: [DLA, YDE],
    ready: true,
    readsReady: true,
    setCurrentBranch: () => undefined,
  }),
}));

const identity = { username: "panel-test", workspaceSlug: "panel-test" };
const ITEM = { id: "11111111-1111-4111-8111-111111111111", name: "Filtre à huile", unit: "PIECE" as const };
const store = (branch: BranchOption, quantity: number) => ({
  locationId: `44444444-4444-4444-8444-4444444444${branch.code === "DLA" ? "01" : "02"}`,
  locationName: `Magasin ${branch.name}`,
  branchId: branch.id,
  branchCode: branch.code,
  quantity,
});

const issue: StockMovementListItem = {
  id: "22222222-2222-4222-8222-222222222222",
  movementNumber: 3,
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
  location: { id: "44444444-4444-4444-8444-444444444401", name: "Magasin Douala", branchId: DLA.id },
  asset: { id: "33333333-3333-4333-8333-333333333333", assetCode: "LT-101", registrationNumber: null },
  workOrder: null,
  returnedQuantity: 1,
  purchaseOrder: null,
  transferOrder: null,
};

function show(
  role: Role,
  item: Partial<InventoryItemDetail> = {},
  movements: StockMovementListItem[] = [],
  modules: MeContext["enabledModules"] = [],
  expected: PurchaseExpectedItem[] = [],
) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const body = String(input).endsWith(`/v1/inventory-items/${ITEM.id}`)
        ? { ...ITEM, category: null, minimumQuantity: 5, active: true, version: 1, onHand: [store(DLA, 6), store(YDE, 2)], ...item }
        : { items: String(input).startsWith("/v1/purchase-orders/expected") ? expected : movements, nextCursor: null };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }),
  );
  const me: MeContext = {
    workspaceId: "ws",
    principalId: "p",
    principalType: "HUMAN",
    membershipId: "m",
    displayName: "Test",
    workspaceName: "Transports Ngwa",
    role,
    branchScope: "ALL",
    enabledModules: ["CORE", "INVENTORY", ...modules],
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
  };
  render(
    <MeCtx.Provider value={me}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ItemPanel part={ITEM} onClose={vi.fn()} />
      </QueryClientProvider>
    </MeCtx.Provider>,
  );
}

async function actions(): Promise<string[]> {
  const bar = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="item-actions"]');
    expect(found).not.toBeNull();
    return found!;
  });
  return within(bar)
    .queryAllByRole("button")
    .map((button) => button.textContent ?? "");
}

const panel = () => (document.querySelector('[data-slot="item-panel"]')?.textContent ?? "").replace(/[\u00a0\u202f]/g, " ");

describe("ItemPanel", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" }));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
    branches.current = undefined;
  });

  it("adds up every store and names each one", async () => {
    show("DIRECTOR");
    await actions();
    expect(panel()).toContain("All stores8M");
    expect(panel()).toContain("Magasin Douala6");
    expect(panel()).toContain("Magasin Yaoundé2");
  });

  it("shows only the store of the branch in view", async () => {
    branches.current = YDE;
    show("DIRECTOR");
    await actions();
    expect(panel()).toContain("Yaoundé2");
    expect(panel()).not.toContain("Magasin Douala");
  });

  it.each([
    ["DIRECTOR", ["Receive", "Take out", "Edit item"]],
    ["ADMIN", ["Receive", "Take out", "Count", "Edit item"]],
    ["TECHNICIAN", ["Receive", "Take out", "Count"]],
    ["FINANCE", []],
  ] as const)("offers the %s what the role can do", async (role, expected) => {
    show(role);
    expect(await actions()).toEqual(expected);
  });

  it.each([
    ["DIRECTOR", true],
    ["ADMIN", true],
    ["TECHNICIAN", true],
    ["FINANCE", false],
  ] as const)("lets the %s order the item only while Purchasing is on, if the role may order: %s", async (role, may) => {
    show(role, {}, [], ["PURCHASING"]);
    expect((await actions()).includes("Order")).toBe(may);
    cleanup();
    show(role);
    expect(await actions()).not.toContain("Order");
  });

  it("opens the order with the item filled in", async () => {
    show("TECHNICIAN", { onHand: [store(DLA, 1)] }, [], ["PURCHASING"]);
    await actions();
    await userEvent.setup().click(screen.getByRole("button", { name: "Order" }));
    const form = await screen.findByRole("dialog", { name: "New purchase order" });
    expect(within(form).getByRole<HTMLInputElement>("combobox", { name: /^Item/ }).value).toBe("Filtre à huile");
  });

  it("says the item is already on order, opens that order, and offers to order more instead", async () => {
    const order = { id: "5a000000-0000-4000-8000-000000000001", orderNumber: 42 };
    const coming = [{ itemId: ITEM.id, expectedQuantity: 4, toApproveQuantity: 0, orderCount: 1, order }];
    show("TECHNICIAN", {}, [], ["PURCHASING"], coming);
    const link = await screen.findByRole("link", { name: "On order: 4" });
    expect(link.getAttribute("href")).toBe(`/stock/orders/${order.id}`);
    expect(await actions()).toContain("Order more");
    expect(await actions()).not.toContain("Order");
    cleanup();
    show("TECHNICIAN", {}, [], [], coming);
    await actions();
    expect(panel()).not.toContain("On order");
  });

  it("offers opening stock only while a store in view never held the item", async () => {
    branches.current = YDE;
    show("ADMIN", { onHand: [store(DLA, 6)] });
    expect(await actions()).toContain("Opening stock");
    cleanup();
    branches.current = DLA;
    show("ADMIN", { onHand: [store(DLA, 6)] });
    expect(await actions()).not.toContain("Opening stock");
  });

  it("starts nothing but an edit from an item that is no longer used", async () => {
    show("ADMIN", { active: false }, [], ["PURCHASING"]);
    expect(await actions()).toEqual(["Edit item"]);
    expect(panel()).toContain("Inactive");
  });

  it.each([
    [150_000, "The store's value is corrected by +150 000 FCFA; the quantity stays the same."],
    [null, "The store's value is corrected; the quantity stays the same."],
  ])("says what a corrected value of %s changed, after its date and store", async (valueMinor, sentence) => {
    show("DIRECTOR", {}, [{ ...issue, kind: "ADJUSTMENT", quantity: 0, valueMinor, asset: null, returnedQuantity: null }]);
    await waitFor(() => expect(panel()).toContain("Value corrected"));
    expect(panel()).toContain(`14 Dec 2026 · Magasin DoualaThe prices of what came in and what went out no longer matched. ${sentence}`);
  });

  it("puts back what is left of an issue from its line", async () => {
    show("TECHNICIAN", {}, [issue]);
    const back = await screen.findByRole("button", { name: "Return items" });
    await userEvent.setup().click(back);
    expect(await screen.findByRole("dialog", { name: /Return items/ })).toBeTruthy();
  });

  it("offers no return once everything came back, nor to someone who cannot issue", async () => {
    show("TECHNICIAN", {}, [{ ...issue, returnedQuantity: 4 }]);
    expect(await screen.findByText("All returned")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Return items" })).toBeNull();
    cleanup();
    show("FINANCE", {}, [issue]);
    await waitFor(() => expect(panel()).toContain("LT-101"));
    expect(screen.queryByRole("button", { name: "Return items" })).toBeNull();
  });
});
