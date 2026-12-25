// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InventoryItemDetail } from "@routiq/contracts";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { openSelect } from "../test-select.js";
import { CountStockForm, signedQuantity, toCountStockPayload } from "./CountStockForm.js";
import type { PartChoice } from "./PartForms.js";

const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const filter: PartChoice = { id: ITEM_ID, name: "Filtre à huile", unit: "PIECE" };

describeCommandForm("CountStockForm", {
  command: "count-stock",
  render: ({ client, onDismiss }) => <CountStockForm part={filter} branchCode="DLA" client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect((screen.getByLabelText(/^Item/) as HTMLInputElement).value).toBe("Filtre à huile");
    expect((screen.getByLabelText(/^Counted on the shelf/) as HTMLInputElement).value).toBe("");
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText(/^Counted on the shelf/), "7");
  },
  payload: {
    countId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    itemId: ITEM_ID,
    branchCode: "DLA",
    countedQuantity: 7,
  },
  refusal: "STOCK_COUNT_REASON_REQUIRED",
});

const identity = { username: "count-test", workspaceSlug: "count-test" };
const detail: InventoryItemDetail = {
  id: ITEM_ID,
  name: "Filtre à huile",
  unit: "PIECE",
  category: null,
  minimumQuantity: null,
  active: true,
  rowVersion: 1,
  onHand: [
    {
      locationId: "44444444-4444-4444-8444-444444444444",
      locationName: "Magasin principal",
      branchId: "55555555-5555-4555-8555-555555555555",
      branchCode: "DLA",
      quantity: 9,
    },
  ],
};

describe("CountStockForm (#759)", () => {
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

  function open(client = fakeClient()) {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CountStockForm part={filter} branchCode="DLA" client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    return client;
  }

  it("enter 7 where the system says 9: shows a difference of −2, asks for a reason, then sends it", async () => {
    const client = open();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Counted on the shelf/), "7");
    await waitFor(() => expect(document.querySelector("[data-slot=count-system]")?.textContent).toMatch(/9 pieces/));
    await waitFor(() =>
      expect(document.querySelector("[data-slot=count-difference]")?.textContent).toMatch(/Difference: −2/),
    );

    await user.click(screen.getByRole("button", { name: "Save the count" }));
    expect(await screen.findAllByText("The count differs from the system: choose a reason.")).not.toHaveLength(0);
    expect(client.seen).toHaveLength(0);

    await openSelect(user, screen.getByRole("combobox", { name: /Reason for the difference/ }));
    await user.click(await screen.findByRole("option", { name: "Lost" }));
    await user.click(screen.getByRole("button", { name: "Save the count" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).toEqual({
      countId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      itemId: ITEM_ID,
      branchCode: "DLA",
      countedQuantity: 7,
      reasonCode: "LOST",
    });
  });

  it("asks no reason when the count matches the system", async () => {
    open();
    await userEvent.setup().type(screen.getByLabelText(/^Counted on the shelf/), "9");
    await waitFor(() => expect(document.querySelector("[data-slot=count-difference]")?.textContent).toMatch(/Difference: 0/));
    expect(screen.queryByRole("combobox", { name: /Reason for the difference/ })).toBeNull();
  });

  it("keeps the system's number back until a count is typed, so the shelf is counted and not copied", async () => {
    open();
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining(ITEM_ID), expect.anything()));
    await act(async () => {});
    const shown = () => document.querySelectorAll("[data-slot=count-system], [data-slot=count-difference]").length;
    expect(shown()).toBe(0);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Counted on the shelf/), "7");
    await waitFor(() => expect(shown()).toBe(2));
    expect(screen.getByRole("combobox", { name: /Reason for the difference/ }).closest("[data-required]")).not.toBeNull();
    await user.clear(screen.getByLabelText(/^Counted on the shelf/));
    await waitFor(() => expect(shown()).toBe(0));
  });

  it("sends words only for OTHER, and no reason for a matching count", () => {
    const base = { itemId: ITEM_ID, branchCode: "DLA", systemQuantity: 9 };
    expect(toCountStockPayload("c", { ...base, countedQuantity: 9, reasonCode: "LOST" })).toEqual({
      countId: "c",
      itemId: ITEM_ID,
      branchCode: "DLA",
      countedQuantity: 9,
    });
    expect(toCountStockPayload("c", { ...base, countedQuantity: 2, reasonCode: "OTHER", reasonText: "Rouille" })).toMatchObject({
      reasonCode: "OTHER",
      reasonText: "Rouille",
    });
    expect(toCountStockPayload("c", { ...base, countedQuantity: 2, reasonCode: "LOST", reasonText: "x" })).not.toHaveProperty(
      "reasonText",
    );
    expect([signedQuantity(-2), signedQuantity(3), signedQuantity(0)]).toEqual(["−2", "+3", "0"]);
  });
});
