// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { StockLedgerItem } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { i18n } from "../i18n/index.js";
import { MovementsTable } from "./Movements.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children?: ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
}));

const adjustment = {
  id: "88888888-8888-4888-8888-888888888888",
  movementNumber: 2,
  kind: "ADJUSTMENT",
  opening: false,
  economicDate: "2026-12-24",
  quantity: 0,
  unitPriceMinor: null,
  valueMinor: 150_000,
  currency: "XAF",
  supplierId: null,
  supplierName: null,
  warrantyEndDate: null,
  flags: [],
  reversesMovementId: null,
  reversedByMovementId: null,
  location: { id: "44444444-4444-4444-8444-444444444444", name: "Magasin principal", branchId: "55555555-5555-4555-8555-555555555555" },
  asset: null,
  workOrder: null,
  returnedQuantity: null,
  purchaseOrder: null,
  transferOrder: null,
  count: null,
  item: { id: "11111111-1111-4111-8111-111111111111", name: "Pneu", unit: "PIECE" },
} satisfies StockLedgerItem;

const count = { countedQuantity: 0, systemQuantity: 0, reasonCode: "VALUE_CORRECTION" } as unknown as NonNullable<StockLedgerItem["count"]>;

function show(row: StockLedgerItem) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MeCtx.Provider value={{ role: "ADMIN", enabledModules: ["STOCK"] } as unknown as MeContext}>
        <MovementsTable rows={[row]} valueShown emptyState={null} exportAs="not-a-list" />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
}

describe("a value correction in the movements", () => {
  afterEach(cleanup);
  afterAll(() => i18n.changeLanguage("fr-CM"));

  describe.each([
    ["en", "Value corrected", "The prices of what came in and what went out no longer matched. The store's value is corrected; the quantity stays the same."],
    ["fr-CM", "Valeur corrigée", "Les articles reçus et les articles sortis n'avaient plus le même prix. La valeur du magasin est corrigée ; la quantité ne change pas."],
  ])("in %s", (language, kind, why) => {
    beforeAll(() => i18n.changeLanguage(language));

    it("that no count made reads as a corrected value and opens no count", () => {
      show(adjustment);
      expect(screen.getByText(kind)).toBeTruthy();
      expect(screen.getByText(why)).toBeTruthy();
      expect(screen.queryByRole("link")).toBeNull();
    });
  });

  it("fits the phone's one line", async () => {
    await i18n.changeLanguage("en");
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    show(adjustment);
    vi.unstubAllGlobals();
    expect(screen.getByText(/Quantity unchanged/)).toBeTruthy();
    expect(screen.queryByText(/taken out at a price/)).toBeNull();
  });

  it("that a count made still opens the counts", async () => {
    await i18n.changeLanguage("en");
    show({ ...adjustment, count });
    expect(screen.getByText("Corrected by a count")).toBeTruthy();
    expect(screen.queryByText("Value corrected")).toBeNull();
    expect(screen.getByRole("link", { name: "0 counted, 0 in the system" }).getAttribute("href")).toBe("/stock/counts");
  });
});
