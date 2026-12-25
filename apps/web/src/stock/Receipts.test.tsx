// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModuleCode, Role, StockMovementDetail, StockMovementListItem } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { PartReceipts } from "./Receipts.js";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({ children, to }: { children?: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

const identity = { username: "receipts-test", workspaceSlug: "receipts-test" };
const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const RECEIPT_ID = "22222222-2222-4222-8222-222222222222";
const REVERSAL_ID = "33333333-3333-4333-8333-333333333333";
const location = { id: "44444444-4444-4444-8444-444444444444", name: "Magasin", branchId: "55555555-5555-4555-8555-555555555555" };
// A supplier name long enough to be cut on a 390 px row.
const SUPPLIER = "Auto Pièces Akwa et Fils, quincaillerie générale du port de Douala";

const receipt: StockMovementListItem = {
  id: RECEIPT_ID,
  movementNumber: 1,
  kind: "RECEIPT",
  opening: false,
  economicDate: "2026-12-10",
  quantity: 10,
  unitPriceMinor: 5_000,
  valueMinor: 50_000,
  currency: "XAF",
  supplierId: "55555555-5555-4555-8555-555555555555",
  supplierName: SUPPLIER,
  warrantyEndDate: "2027-06-30",
  flags: [],
  reversesMovementId: null,
  reversedByMovementId: null,
  location,
  asset: null,
  workOrder: null,
  returnedQuantity: null,
  purchaseOrder: null,
  transferOrder: null,
};

const reversed: StockMovementListItem = { ...receipt, reversedByMovementId: REVERSAL_ID };
const reversal: StockMovementListItem = {
  ...receipt,
  id: REVERSAL_ID,
  movementNumber: 2,
  kind: "RECEIPT_REVERSAL",
  economicDate: "2026-12-12",
  quantity: -10,
  valueMinor: -50_000,
  supplierId: null,
  supplierName: null,
  warrantyEndDate: null,
  reversesMovementId: RECEIPT_ID,
};

let served: StockMovementListItem[] = [];

function phone() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function me(role: Role, enabledModules: ModuleCode[]): MeContext {
  return {
    workspaceId: "ws",
    principalId: "p",
    principalType: "HUMAN",
    membershipId: "m",
    displayName: "Test",
    workspaceName: "Transports Ngwa",
    role,
    branchScope: "ALL",
    enabledModules,
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
  };
}

function show(role: Role = "DIRECTOR", modules: ModuleCode[] = ["CORE", "INVENTORY"]) {
  return render(
    <MeCtx.Provider value={me(role, modules)}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PartReceipts itemId={ITEM_ID} partName="Filtre à huile" />
      </QueryClientProvider>
    </MeCtx.Provider>,
  );
}

/** The second line of each phone row, in order. */
async function metaLines(container: HTMLElement): Promise<string[]> {
  await waitFor(() => expect(container.querySelector('[data-slot="data-table-row-meta"]')).not.toBeNull());
  // Money and dates group with non-breaking spaces; read them as spaces.
  return [...container.querySelectorAll('[data-slot="data-table-row-meta"]')].map((el) =>
    (el.textContent ?? "").replace(/[\u00a0\u202f]/g, " "),
  );
}

describe("PartReceipts on a phone (#757, #828 review)", () => {
  beforeEach(() => {
    phone();
    sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(JSON.stringify({ items: served, nextCursor: null }), { status: 200 }))),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
  });
  afterAll(() => i18n.changeLanguage("fr-CM"));

  describe("in English", () => {
    beforeAll(() => i18n.changeLanguage("en"));

    it("puts quantity × unit price and the warranty ahead of the supplier", async () => {
      served = [receipt];
      const { container } = show();
      expect(await metaLines(container)).toEqual([`10 × 5 000 FCFA · Wty 30/06/2027 · ${SUPPLIER}`]);
      const row = container.querySelector('[data-slot="data-table-row"]');
      expect(row?.textContent?.replace(/[\u00a0\u202f]/g, " ")).toContain("50 000 FCFA");
      expect(row?.textContent).toContain("Received");
    });

    it("keeps a cancelled receipt beside the row that cancelled it", async () => {
      served = [reversal, reversed];
      const { container } = show();
      const lines = await metaLines(container);
      expect(lines).toEqual(["-10 × 5 000 FCFA", `10 × 5 000 FCFA · Wty 30/06/2027 · ${SUPPLIER}`]);
      const rows = [...container.querySelectorAll('[data-slot="data-table-row"]')].map((el) => el.textContent ?? "");
      expect(rows[0]).toContain("Cancellation");
      expect(rows[1]).toContain("Cancelled");
    });

    it("gives the Technicien the receipt by count, with no price or total (#834)", async () => {
      // The read sends the Technicien no value: the row is drawn without it.
      served = [{ ...receipt, unitPriceMinor: null, valueMinor: null }];
      const { container } = show("TECHNICIAN");
      expect(await metaLines(container)).toEqual([`Qty 10 · Wty 30/06/2027 · ${SUPPLIER}`]);
      const row = container.querySelector('[data-slot="data-table-row"]');
      expect(row?.textContent).not.toContain("FCFA");
      expect(screen.queryByText("Total")).toBeNull();
    });

    it("shows opening stock with its price and no supplier (owner, 2026-12-15)", async () => {
      served = [{ ...receipt, opening: true, supplierName: null, warrantyEndDate: null }];
      const { container } = show();
      expect(await metaLines(container)).toEqual(["10 × 5 000 FCFA · Opening stock"]);
      expect(container.querySelector('[data-slot="data-table-row"]')?.textContent).not.toContain("Not recorded");
    });

    it("shows the Technicien opening stock by count, with no price", async () => {
      served = [{ ...receipt, opening: true, supplierName: null, warrantyEndDate: null, unitPriceMinor: null, valueMinor: null }];
      const { container } = show("TECHNICIAN");
      expect(await metaLines(container)).toEqual(["Qty 10 · Opening stock"]);
      expect(container.querySelector('[data-slot="data-table-row"]')?.textContent).not.toContain("FCFA");
    });

    describe("a receipt that came with a purchase order", () => {
      const ordered: StockMovementListItem = {
        ...receipt,
        purchaseOrder: { id: "66666666-6666-4666-8666-666666666666", orderNumber: 14 },
      };
      const detail: StockMovementDetail = {
        ...ordered,
        item: { id: ITEM_ID, name: "Filtre à huile", unit: "PIECE" },
        warrantyStartDate: null,
        warrantyKmLimit: null,
        reasonCode: null,
        reasonText: null,
        entry: null,
        evidence: [],
        createdAt: "2026-12-10T08:00:00Z",
      };
      const openReceipt = async (role: Role, modules: ModuleCode[]) => {
        served = [ordered];
        vi.stubGlobal(
          "fetch",
          vi.fn(async (input: string) =>
            Response.json(String(input).includes(RECEIPT_ID) ? detail : { items: served, nextCursor: null }),
          ),
        );
        const { container } = show(role, modules);
        await metaLines(container);
        fireEvent.click(container.querySelector('[data-slot="data-table-row"] button, button[data-slot="data-table-row"]')!);
        return screen.findByText("PO-0014");
      };

      it("opens its order while Purchasing is on", async () => {
        const order = await openReceipt("DIRECTOR", ["CORE", "INVENTORY", "PURCHASING"]);
        expect(order.closest("a")?.getAttribute("href")).toBe("/stock/orders/$orderId");
      });

      it("names its order without a link while Purchasing is off, or for a role that reads none", async () => {
        expect((await openReceipt("DIRECTOR", ["CORE", "INVENTORY"])).closest("a")).toBeNull();
        cleanup();
        expect((await openReceipt("FINANCE", ["CORE", "INVENTORY", "PURCHASING"])).closest("a")).toBeNull();
      });
    });

    it("says no receipts yet instead of a zero row", async () => {
      served = [];
      show();
      expect(await screen.findByText("No receipts of Filtre à huile yet.")).toBeTruthy();
    });
  });

  describe("in French", () => {
    beforeAll(() => i18n.changeLanguage("fr-CM"));

    it("reads the same short facts first", async () => {
      served = [receipt];
      const { container } = show();
      const [line] = await metaLines(container);
      expect(line).toMatch(new RegExp(`^10 × 5 000 FCFA · Gar\\. 30/06/2027 · ${SUPPLIER}$`));
    });

    it("calls opening stock « Stock d'ouverture »", async () => {
      served = [{ ...receipt, opening: true, supplierName: null, warrantyEndDate: null }];
      const { container } = show();
      expect(await metaLines(container)).toEqual(["10 × 5 000 FCFA · Stock d'ouverture"]);
    });
  });
});
