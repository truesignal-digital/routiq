// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InventoryItemDetail } from "@routiq/contracts";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { IssuePartsForm, storeBalance, toIssueStockPayload, type IssueTarget } from "./IssuePartsForm.js";
import type { PartChoice } from "./PartForms.js";

const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const ASSET_ID = "22222222-2222-4222-8222-222222222222";
const WORK_ORDER_ID = "33333333-3333-4333-8333-333333333333";
const filter: PartChoice = { id: ITEM_ID, name: "Filtre à huile", unit: "PIECE" };
const vehicle: IssueTarget = { kind: "vehicle", assetId: ASSET_ID, label: "LT 123 AB", branchCode: "DLA" };

describeCommandForm("IssuePartsForm", {
  command: "issue-stock",
  render: ({ client, onDismiss }) => <IssuePartsForm target={vehicle} part={filter} client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect(screen.getByText("LT 123 AB")).toBeTruthy();
    expect((screen.getByLabelText(/^Part/) as HTMLInputElement).value).toBe("Filtre à huile");
    expect((screen.getByLabelText(/^Quantity/) as HTMLInputElement).value).toBe("");
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText(/^Quantity/), "2");
  },
  payload: {
    movementId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    entryId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    itemId: ITEM_ID,
    quantity: 2,
    economicDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    assetId: ASSET_ID,
  },
  refusal: "WORK_ORDER_NOT_OPEN",
});

const identity = { username: "issue-test", workspaceSlug: "issue-test" };
const detail: InventoryItemDetail = {
  id: ITEM_ID,
  name: "Filtre à huile",
  unit: "PIECE",
  category: null,
  minimumQuantity: null,
  active: true,
  rowVersion: 1,
  onHand: [
    { locationId: "44444444-4444-4444-8444-444444444444", locationName: "Magasin principal", branchId: "55555555-5555-4555-8555-555555555555", branchCode: "DLA", quantity: 3 },
    { locationId: "66666666-6666-4666-8666-666666666666", locationName: "Magasin principal", branchId: "77777777-7777-4777-8777-777777777777", branchCode: "YDE", quantity: 40 },
  ],
};

describe("IssuePartsForm (#758)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => {
    sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify(detail), { status: 200 }))));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
  });

  it("shows the balance of the vehicle's branch store and warns when the issue goes below it, then still sends", async () => {
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <IssuePartsForm target={vehicle} part={filter} client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("In store: 3 Piece")).toBeTruthy();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Quantity/), "3");
    expect(document.querySelector("[data-slot=issue-below-balance]")).toBeNull();
    await user.clear(screen.getByLabelText(/^Quantity/));
    await user.type(screen.getByLabelText(/^Quantity/), "5");
    await waitFor(() =>
      expect(document.querySelector("[data-slot=issue-below-balance]")?.textContent).toMatch(/holds 3.*balance to -2/),
    );
    await user.click(screen.getByRole("button", { name: "Take the parts out" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).toMatchObject({ quantity: 5, assetId: ASSET_ID });
  });

  it("names the work order, not the vehicle, when issuing to a work order", () => {
    const payload = toIssueStockPayload(
      { movementId: "m", entryId: "e" },
      { kind: "work-order", workOrderId: WORK_ORDER_ID, label: "WO-0007", branchCode: "DLA" },
      { itemId: ITEM_ID, quantity: 2, economicDate: "2026-12-14" },
    );
    expect(payload).toEqual({ movementId: "m", entryId: "e", itemId: ITEM_ID, quantity: 2, economicDate: "2026-12-14", workOrderId: WORK_ORDER_ID });
  });

  it("counts only the store of the vehicle's branch, and 0 where it has none", () => {
    expect(storeBalance(detail.onHand, "DLA")).toBe(3);
    expect(storeBalance(detail.onHand, "BFS")).toBe(0);
    expect(storeBalance(undefined, "DLA")).toBeUndefined();
  });
});
