// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PurchaseExpectedItem, PurchaseLastPrice, PurchaseOrderDetail } from "@routiq/contracts";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { purchaseOrder } from "../test/purchase-order.js";
import { PurchaseOrderForm, type PurchaseOrderStart } from "./PurchaseOrderForm.js";
import { supplierRow } from "../test/supplier.js";

const FILTER_ID = "11111111-1111-4111-8111-111111111111";
const TIRE_ID = "11111111-1111-4111-8111-111111111112";
const SUPPLIER_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_SUPPLIER_ID = "44444444-4444-4444-8444-444444444445";
const THIS_YEAR = new Date().getFullYear();
const uuid = expect.stringMatching(/^[0-9a-f-]{36}$/);
const sessionIdentity = { username: "herve", workspaceSlug: "sotrafret" };

const technician: MeContext = {
  workspaceId: "11111111-1111-4111-8111-111111111119",
  principalId: "22222222-2222-4222-8222-222222222222",
  principalType: "HUMAN",
  membershipId: "33333333-3333-4333-8333-333333333333",
  role: "TECHNICIAN",
  branchScope: "ALL",
  enabledModules: ["CORE", "ASSETS", "FINANCE", "INVENTORY", "PURCHASING"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
  displayName: "Hervé Nkoulou",
  workspaceName: "Sotrafret",
};

const items = [
  { id: FILTER_ID, name: "Filtre à huile" },
  { id: TIRE_ID, name: "Pneu 315/80" },
].map((item) => ({ ...item, unit: "PIECE", category: null, minimumQuantity: null, active: true, rowVersion: 1 }));

/** What the server answers for each supplier; a supplier missing here is a failed lookup. */
let lastPrices: Record<string, PurchaseLastPrice[] | Promise<PurchaseLastPrice[]>>;
const DOUALA = { id: "b1", code: "DLA", name: "Douala" };
let branchList = [DOUALA];
/** What each branch still expects, by its id or "ALL"; a branch missing here is a failed lookup. */
let expected: Record<string, PurchaseExpectedItem[]>;
const price = (itemId: string, unitPriceMinor: number, submittedAt = `${THIS_YEAR}-06-03T10:00:00.000Z`) => ({
  itemId,
  unitPriceMinor,
  submittedAt,
});

beforeEach(() => {
  lastPrices = {};
  branchList = [DOUALA];
  expected = { ALL: [], b1: [], b2: [] };
  sessionStore.save({ ...sessionIdentity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(input, "http://test");
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url.pathname === "/v1/inventory-items") return json({ items, nextCursor: null });
      if (url.pathname === "/v1/reference/asset-registration") {
        return json({ assetClasses: [], branches: branchList });
      }
      const prices = lastPrices[url.searchParams.get("supplierId") ?? ""];
      if (url.pathname === "/v1/purchase-orders/last-prices" && prices !== undefined) {
        // One price a page, so the form has to ask for every page.
        const all = await prices;
        const at = Number(url.searchParams.get("cursor") ?? 0);
        return json({ items: all.slice(at, at + 1), nextCursor: at + 1 < all.length ? String(at + 1) : null });
      }
      const coming = expected[url.searchParams.get("branchId") ?? "ALL"];
      if (url.pathname === "/v1/purchase-orders/expected" && coming !== undefined) return json({ items: coming, nextCursor: null });
      if (url.pathname !== "/v1/suppliers") return new Response("{}", { status: 503 });
      return json({
        items: [
          { id: SUPPLIER_ID, displayName: "Garage Akwa" },
          { id: OTHER_SUPPLIER_ID, displayName: "Pneus du Wouri" },
        ].map((supplier) => supplierRow({ ...supplier, kind: "PARTS_SELLER" })),
        nextCursor: null,
      });
    }),
  );
});

afterEach(() => {
  sessionStore.logout(sessionIdentity);
  vi.unstubAllGlobals();
});

async function pickItem(user: UserEvent, line: number, name: string) {
  await user.type(screen.getAllByRole("combobox", { name: /^Item/ })[line]!, name.slice(0, 3));
  await user.click(await screen.findByRole("option", { name: new RegExp(name) }));
}

async function fill(user: UserEvent) {
  await user.click(screen.getByRole("combobox", { name: "Supplier" }));
  await user.click(await screen.findByRole("option", { name: /Garage Akwa/ }));
  await pickItem(user, 0, "Filtre à huile");
  await user.type(screen.getByLabelText("Quantity"), "10");
  await user.type(screen.getByLabelText("Unit price"), "5000");
  await user.tab();
}

describeCommandForm("PurchaseOrderForm", {
  command: "submit-purchase-order",
  render: ({ client, onDismiss }) => (
    <MeCtx.Provider value={technician}>
      <PurchaseOrderForm client={client} onDismiss={onDismiss} />
    </MeCtx.Provider>
  ),
  opened: () => {
    expect(screen.getByRole("combobox", { name: "Supplier" }).textContent).toContain("Choose a supplier");
    expect(document.querySelectorAll("[data-slot=order-line]")).toHaveLength(1);
  },
  fill,
  payload: {
    orderId: uuid,
    revisionId: uuid,
    branchCode: "DLA",
    supplierId: SUPPLIER_ID,
    lines: [{ lineKey: uuid, itemId: FILTER_ID, quantity: 10, unitPriceMinor: 5000 }],
  },
});

describe("PurchaseOrderForm", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  function open(order?: PurchaseOrderDetail, start?: PurchaseOrderStart) {
    const client = fakeClient();
    const onDone = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MeCtx.Provider value={technician}>
          <PurchaseOrderForm order={order} start={start} client={client} onDone={onDone} onDismiss={vi.fn()} />
        </MeCtx.Provider>
      </QueryClientProvider>,
    );
    return { client, onDone, user: userEvent.setup() };
  }
  const total = () => document.querySelector("[data-slot=order-total]")?.textContent;
  const submit = (user: UserEvent) => user.click(screen.getByRole("button", { name: "Send for approval" }));

  it("adds items, totals them, and sends the ones left", async () => {
    const { client, onDone, user } = open();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Add an item" }));
    // A line nobody filled has no total, so the order has none yet.
    expect(total()).not.toMatch(/50/);
    await pickItem(user, 1, "Pneu 315/80");
    await user.type(screen.getAllByLabelText("Quantity")[1]!, "8");
    await user.type(screen.getAllByLabelText("Unit price")[1]!, "150000");
    await waitFor(() => expect(total()).toMatch(/1\D250\D000/));
    await user.click(screen.getByRole("button", { name: /Remove item 1/ }));
    await waitFor(() => expect(total()).toMatch(/1\D200\D000/));
    await submit(user);
    await waitFor(() => expect(client.seen).toHaveLength(1));
    const payload = client.seen[0]!.payload as { orderId: string };
    expect(payload).toMatchObject({
      lines: [{ lineKey: uuid, itemId: TIRE_ID, quantity: 8, unitPriceMinor: 150000 }],
    });
    expect(onDone).toHaveBeenCalledWith(payload.orderId);
  });

  it("starts from an item and its branch, fills in its last price, and sends them", async () => {
    lastPrices = { [SUPPLIER_ID]: [price(FILTER_ID, 5_500)] };
    const { client, user } = open(undefined, {
      item: { id: FILTER_ID, name: "Filtre à huile", unit: "PIECE" },
      branchCode: "DLA",
    });
    expect(screen.getByRole<HTMLInputElement>("combobox", { name: /^Item/ }).value).toBe("Filtre à huile");
    // How many to buy is the person's call, so nothing is suggested.
    expect(screen.getByLabelText<HTMLInputElement>("Quantity").value).toBe("");
    await user.click(screen.getByRole("combobox", { name: "Supplier" }));
    await user.click(await screen.findByRole("option", { name: /Garage Akwa/ }));
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Unit price").value.replace(/\D/g, "")).toBe("5500"));
    await user.type(screen.getByLabelText("Quantity"), "4");
    await submit(user);
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.payload).toMatchObject({
      branchCode: "DLA",
      lines: [{ itemId: FILTER_ID, quantity: 4, unitPriceMinor: 5_500 }],
    });
  });

  it("corrects a rejected order: same order and lines, a new version, and the row version it read", async () => {
    const order = purchaseOrder({ status: "REJECTED" });
    const { client, user } = open(order);
    const quantity = screen.getByLabelText("Quantity");
    await user.clear(quantity);
    await user.type(quantity, "6");
    await submit(user);
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]!.envelope).toMatchObject({ expectedVersion: 2 });
    const payload = client.seen[0]!.payload as { revisionId: string };
    expect(payload).toEqual({
      orderId: order.id,
      revisionId: uuid,
      branchCode: "DLA",
      supplierId: SUPPLIER_ID,
      lines: [{ lineKey: order.lines[0]!.lineKey, itemId: FILTER_ID, quantity: 6, unitPriceMinor: 5000 }],
    });
    expect(payload.revisionId).not.toBe(order.revisionId);
  });

  describe("an item already on order", () => {
    const warning = () => document.querySelector("[data-slot=already-on-order]")?.textContent;
    const coming = (over: Partial<PurchaseExpectedItem> = {}): PurchaseExpectedItem => ({
      itemId: FILTER_ID,
      expectedQuantity: 4,
      toApproveQuantity: 0,
      orderCount: 1,
      order: { id: "5a000000-0000-4000-8000-000000000001", orderNumber: 42 },
      ...over,
    });
    const filter = { id: FILTER_ID, name: "Filtre à huile", unit: "PIECE" as const };

    it("says so on the line, for the item chosen, and still sends", async () => {
      expected = { ...expected, b1: [coming()] };
      const { client, user } = open();
      await fill(user);
      await waitFor(() => expect(warning()).toBe("On order: 4, on PO-0042. This order comes on top."));
      await submit(user);
      await waitFor(() => expect(client.seen).toHaveLength(1));
    });

    it("goes when the line changes to an item nobody has ordered", async () => {
      expected = { ...expected, b1: [coming()] };
      const { user } = open(undefined, { item: filter });
      await waitFor(() => expect(warning()).toContain("On order: 4"));
      await user.clear(screen.getByRole("combobox", { name: /^Item/ }));
      await pickItem(user, 0, "Pneu 315/80");
      await waitFor(() => expect(warning()).toBeUndefined());
    });

    it("goes by the branch the order delivers to", async () => {
      branchList = [...branchList, { id: "b2", code: "YDE", name: "Yaoundé" }];
      expected = { ...expected, b2: [coming({ expectedQuantity: 9, orderCount: 2, order: null })] };
      const { user } = open(undefined, { item: filter, branchCode: "YDE" });
      await waitFor(() => expect(warning()).toBe("On order: 9, on 2 orders. This order comes on top."));
      await user.click(screen.getByRole("radio", { name: "Douala" }));
      await waitFor(() => expect(warning()).toBeUndefined());
    });
  });

  describe("the last price", () => {
    const priceField = (line = 0) => screen.getAllByLabelText<HTMLInputElement>("Unit price")[line]!;
    const shownPrice = (line = 0) => priceField(line).value.replace(/\D/g, "");
    const lastPriceLine = () => document.querySelector("[data-slot=last-price]")?.textContent?.replace(/\s/g, " ");
    async function pickSupplier(user: UserEvent, name: RegExp) {
      await user.click(screen.getByRole("combobox", { name: "Supplier" }));
      await user.click(await screen.findByRole("option", { name }));
    }
    async function changeItem(user: UserEvent, name: string) {
      await user.clear(screen.getByRole("combobox", { name: /^Item/ }));
      await pickItem(user, 0, name);
    }

    it("fills the price in, says where it comes from, and sends it", async () => {
      lastPrices = { [SUPPLIER_ID]: [price(TIRE_ID, 125_000), price(FILTER_ID, 5_500, "2025-11-14T10:00:00.000Z")] };
      const { client, user } = open();
      await pickSupplier(user, /Garage Akwa/);
      await pickItem(user, 0, "Pneu 315/80");
      await waitFor(() => expect(shownPrice()).toBe("125000"));
      expect(lastPriceLine()).toBe("Last price: 125 000 FCFA, 3 Jun");
      await user.type(screen.getByLabelText("Quantity"), "2");
      await waitFor(() => expect(total()).toMatch(/250\D000/));
      await user.click(screen.getByRole("button", { name: "Add an item" }));
      await pickItem(user, 1, "Filtre à huile");
      await waitFor(() => expect(shownPrice(1)).toBe("5500"));
      expect(document.querySelectorAll("[data-slot=last-price]")[1]?.textContent).toContain("14 Nov 2025");
      await user.type(screen.getAllByLabelText("Quantity")[1]!, "1");
      await submit(user);
      await waitFor(() => expect(client.seen).toHaveLength(1));
      expect(client.seen[0]!.payload).toMatchObject({ lines: [{ unitPriceMinor: 125_000 }, { unitPriceMinor: 5_500 }] });
    });

    it("leaves the field empty, with no line, for an item never bought there", async () => {
      lastPrices = { [SUPPLIER_ID]: [price(TIRE_ID, 125_000)] };
      const { user } = open();
      await pickSupplier(user, /Garage Akwa/);
      await pickItem(user, 0, "Pneu 315/80");
      await waitFor(() => expect(shownPrice()).toBe("125000"));
      await changeItem(user, "Filtre à huile");
      await waitFor(() => expect(shownPrice()).toBe(""));
      expect(lastPriceLine()).toBeUndefined();
    });

    it("follows the supplier while nobody typed, even after passing through the field", async () => {
      lastPrices = { [SUPPLIER_ID]: [price(TIRE_ID, 125_000)], [OTHER_SUPPLIER_ID]: [price(TIRE_ID, 119_000)] };
      const { user } = open();
      await pickSupplier(user, /Garage Akwa/);
      await pickItem(user, 0, "Pneu 315/80");
      await waitFor(() => expect(shownPrice()).toBe("125000"));
      await user.click(priceField());
      await user.tab();
      await pickSupplier(user, /Pneus du Wouri/);
      await waitFor(() => expect(shownPrice()).toBe("119000"));
      expect(lastPriceLine()).toContain("119 000 FCFA");
    });

    it("clears a filled-in price when the new supplier has none", async () => {
      lastPrices = { [SUPPLIER_ID]: [price(TIRE_ID, 125_000)], [OTHER_SUPPLIER_ID]: [] };
      const { user } = open();
      await pickSupplier(user, /Garage Akwa/);
      await pickItem(user, 0, "Pneu 315/80");
      await waitFor(() => expect(shownPrice()).toBe("125000"));
      await pickSupplier(user, /Pneus du Wouri/);
      await waitFor(() => expect(shownPrice()).toBe(""));
      expect(lastPriceLine()).toBeUndefined();
    });

    it.each([["another price", "118000"], ["nothing", ""]])("keeps %s typed over it when the supplier changes", async (_, typed) => {
      lastPrices = { [SUPPLIER_ID]: [price(TIRE_ID, 125_000)], [OTHER_SUPPLIER_ID]: [price(TIRE_ID, 119_000)] };
      const { user } = open();
      await pickSupplier(user, /Garage Akwa/);
      await pickItem(user, 0, "Pneu 315/80");
      await waitFor(() => expect(shownPrice()).toBe("125000"));
      await user.clear(priceField());
      if (typed !== "") await user.type(priceField(), typed);
      expect(lastPriceLine()).toContain("125 000 FCFA");
      await pickSupplier(user, /Pneus du Wouri/);
      await waitFor(() => expect(lastPriceLine()).toContain("119 000 FCFA"));
      expect(shownPrice()).toBe(typed);
    });

    it("replaces even a typed price when the item changes", async () => {
      lastPrices = { [SUPPLIER_ID]: [price(TIRE_ID, 125_000), price(FILTER_ID, 5_500)] };
      const { user } = open();
      await pickSupplier(user, /Garage Akwa/);
      await pickItem(user, 0, "Pneu 315/80");
      await waitFor(() => expect(shownPrice()).toBe("125000"));
      await user.clear(priceField());
      await user.type(priceField(), "118000");
      await changeItem(user, "Filtre à huile");
      await waitFor(() => expect(shownPrice()).toBe("5500"));
    });

    it("keeps the prices of the order being corrected, whatever the supplier", async () => {
      lastPrices = { [SUPPLIER_ID]: [price(FILTER_ID, 5_500)], [OTHER_SUPPLIER_ID]: [price(FILTER_ID, 6_000)] };
      const { user } = open(purchaseOrder({ status: "REJECTED" }));
      await waitFor(() => expect(lastPriceLine()).toContain("5 500 FCFA"));
      expect(shownPrice()).toBe("5000");
      await pickSupplier(user, /Pneus du Wouri/);
      await waitFor(() => expect(lastPriceLine()).toContain("6 000 FCFA"));
      expect(shownPrice()).toBe("5000");
      await changeItem(user, "Pneu 315/80");
      await waitFor(() => expect(shownPrice()).toBe(""));
    });

    it("does not touch what was typed when the answer comes late", async () => {
      let answer!: (prices: PurchaseLastPrice[]) => void;
      lastPrices = { [SUPPLIER_ID]: new Promise((resolve) => (answer = resolve)) };
      const { user } = open();
      await pickSupplier(user, /Garage Akwa/);
      await pickItem(user, 0, "Pneu 315/80");
      await user.type(priceField(), "118000");
      await act(async () => answer([price(TIRE_ID, 125_000)]));
      await waitFor(() => expect(lastPriceLine()).toContain("125 000 FCFA"));
      expect(shownPrice()).toBe("118000");
    });

    it("sends the order as before when the lookup fails", async () => {
      const { client, user } = open();
      await fill(user);
      expect(lastPriceLine()).toBeUndefined();
      await submit(user);
      await waitFor(() => expect(client.seen).toHaveLength(1));
      expect(client.seen[0]!.payload).toMatchObject({ lines: [{ itemId: FILTER_ID, unitPriceMinor: 5000 }] });
    });
  });

  it("opens no dialog of its own inside one the host already holds", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MeCtx.Provider value={technician}>
          <Dialog open>
            <DialogContent>
              <PurchaseOrderForm surface="panel" client={fakeClient()} onDismiss={vi.fn()} />
            </DialogContent>
          </Dialog>
        </MeCtx.Provider>
      </QueryClientProvider>,
    );
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Send for approval" })).toBeTruthy();
  });
});
