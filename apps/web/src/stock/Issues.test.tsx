// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StockIssueListItem } from "@routiq/contracts";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { WorkOrderParts } from "./Issues.js";

const identity = { username: "issues-test", workspaceSlug: "issues-test" };
const WORK_ORDER_ID = "33333333-3333-4333-8333-333333333333";

function issue(overrides: Partial<StockIssueListItem>): StockIssueListItem {
  return {
    id: "88888888-8888-4888-8888-888888888888",
    movementNumber: 4,
    kind: "ISSUE",
    economicDate: "2026-12-14",
    quantity: -3,
    unitPriceMinor: null,
    valueMinor: -7_500,
    currency: "XAF",
    supplierId: null,
    supplierName: null,
    warrantyEndDate: null,
    flags: [],
    reversesMovementId: null,
    reversedByMovementId: null,
    location: { id: "44444444-4444-4444-8444-444444444444", name: "Magasin principal", branchId: "55555555-5555-4555-8555-555555555555" },
    asset: { id: "22222222-2222-4222-8222-222222222222", assetCode: "TRK-01", registrationNumber: "LT 123 AB" },
    workOrder: { id: WORK_ORDER_ID, number: 7 },
    returnedQuantity: 0,
    purchaseOrder: null,
    transferOrder: null,
    item: { id: "11111111-1111-4111-8111-111111111111", name: "Filtre à huile", unit: "PIECE" },
    ...overrides,
  } as StockIssueListItem;
}

function open(items: StockIssueListItem[], props: Partial<Parameters<typeof WorkOrderParts>[0]> = {}) {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ items }), { status: 200 }))));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WorkOrderParts workOrder={{ id: WORK_ORDER_ID, number: 7, open: true }} {...props} />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

describe("WorkOrderParts (#758)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" }));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
  });

  it("lists the items the work order took, and returns what is still out", async () => {
    const onReturn = vi.fn();
    const user = open([issue({ returnedQuantity: 1 }), issue({ id: "99999999-9999-4999-8999-999999999999", returnedQuantity: 3 })], {
      onReturn,
      onIssue: vi.fn(),
    });
    expect((await screen.findAllByText("Filtre à huile")).length).toBe(2);
    expect(screen.getByText(/3 pieces · .* · 1 back/)).toBeTruthy();
    // The fully returned line offers no return.
    const returns = screen.getAllByRole("button", { name: "Return items" });
    expect(returns).toHaveLength(1);
    await user.click(returns[0]!);
    expect(onReturn).toHaveBeenCalledWith(expect.objectContaining({ issued: 3, returned: 1, target: "WO-0007" }));
    expect(screen.getByRole("button", { name: "Take items out" })).toBeTruthy();
  });

  it("offers no issue on a work order that is not in progress, nor to a viewer who may not issue", async () => {
    open([], { workOrder: { id: WORK_ORDER_ID, number: 7, open: false }, onIssue: vi.fn() });
    expect(await screen.findByText("No items from the store on this work order yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Take items out" })).toBeNull();
    cleanup();
    open([]);
    expect(await screen.findByText("No items from the store on this work order yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Take items out" })).toBeNull();
  });
});
