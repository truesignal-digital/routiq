// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandSubmission, InventoryItemDetail } from "@routiq/contracts";
import { sessionStore } from "../auth/store.js";
import type { CommandClient } from "../commands/client.js";
import { i18n } from "../i18n/index.js";
import { committed, describeCommandForm, fakeClient } from "../test/form-harness.js";
import { openSelect } from "../test-select.js";
import { CountStockForm, signedQuantity, toCountStockPayload } from "./CountStockForm.js";
import type { PartChoice } from "./PartForms.js";

const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const filter: PartChoice = { id: ITEM_ID, name: "Filtre à huile", unit: "PIECE" };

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

describe("CountStockForm in a signed-in workspace", () => {
  beforeEach(() => {
    sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify(detail), { status: 200 }))));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
  });

  describeCommandForm("CountStockForm", {
    command: "count-stock",
    version: 2,
    render: ({ client, onDismiss }) => <CountStockForm part={filter} branchCode="DLA" client={client} onDismiss={onDismiss} />,
    opened: () => {
      expect((screen.getByLabelText(/^Item/) as HTMLInputElement).value).toBe("Filtre à huile");
      expect((screen.getByLabelText(/^Counted on the shelf/) as HTMLInputElement).value).toBe("");
    },
    fill: async (user) => {
      await user.type(screen.getByLabelText(/^Counted on the shelf/), "9");
      await waitFor(() => expect(document.querySelector("[data-slot=count-system]")).not.toBeNull());
    },
    payload: {
      countId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      itemId: ITEM_ID,
      branchCode: "DLA",
      countedQuantity: 9,
      shownQuantity: 9,
    },
    refusal: "STOCK_COUNT_REASON_REQUIRED",
  });
});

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
      shownQuantity: 9,
      reasonCode: "LOST",
    });
    expect(client.seen[0]).toMatchObject({ name: "count-stock", version: 2 });
  });

  /** The store's quantity as its read answers it, changed by the test. */
  function serveQuantity(first: number) {
    const store = { quantity: first, down: false };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL) =>
        store.down
          ? new Response("{}", { status: 500 })
          : new Response(
              JSON.stringify(
                String(url).includes("/v1/inventory-items/")
                  ? { ...detail, onHand: [{ ...detail.onHand[0], quantity: store.quantity }] }
                  : detail,
              ),
              { status: 200 },
            ),
      ),
    );
    return store;
  }
  const systemLine = () => document.querySelector("[data-slot=count-system]")?.textContent ?? "";

  it.each([
    ["the store's new quantity as it reads it again", false],
    ["the quantity the refusal named, when the read fails", true],
  ])("keeps a refused count, shows %s, and sends the next count against it", async (_what, readFails) => {
    const store = serveQuantity(9);
    const seen: CommandSubmission<unknown>[] = [];
    const client: CommandClient = {
      submit: async (submission) => {
        seen.push(submission);
        if (seen.length > 1) return committed({ recordStatus: "APPROVED" });
        store.quantity = 6;
        store.down = readFails;
        return { ok: false, code: "STOCK_COUNT_STALE", metadata: { systemQuantity: 9, onHandQuantity: 6 } };
      },
    };
    const onDismiss = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CountStockForm part={filter} branchCode="DLA" client={client} onDismiss={onDismiss} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Counted on the shelf/), "8");
    await waitFor(() => expect(systemLine()).toMatch(/9 pieces/));
    await openSelect(user, screen.getByRole("combobox", { name: /Reason for the difference/ }));
    await user.click(await screen.findByRole("option", { name: "Lost" }));
    await user.click(screen.getByRole("button", { name: "Save the count" }));

    expect(await screen.findByText(/changed while you were counting.*Count the shelf again/)).toBeTruthy();
    expect(systemLine()).toMatch(/6 pieces/);
    expect((screen.getByLabelText(/^Counted on the shelf/) as HTMLInputElement).value).toBe("8");
    expect(document.querySelector("[data-slot=count-difference]")?.textContent).toMatch(/\+2/);
    expect(onDismiss).not.toHaveBeenCalled();

    // "Lost" explained one missing, not two extra: a second tap asks again instead of sending it.
    expect(screen.getByRole("combobox", { name: /Reason for the difference/ }).textContent).not.toContain("Lost");
    await user.click(screen.getByRole("button", { name: "Save the count" }));
    expect(await screen.findAllByText("The count differs from the system: choose a reason.")).not.toHaveLength(0);
    expect(seen).toHaveLength(1);

    await user.clear(screen.getByLabelText(/^Counted on the shelf/));
    await user.type(screen.getByLabelText(/^Counted on the shelf/), "6");
    await user.click(screen.getByRole("button", { name: "Save the count" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1));
    expect(seen).toHaveLength(2);
    expect(seen[1]?.payload).toMatchObject({ countedQuantity: 6, shownQuantity: 6 });
    expect(seen[1]?.envelope.idempotencyKey).not.toBe(seen[0]?.envelope.idempotencyKey);
  });

  it("keeps the number it showed when the store is read again, so a reason never covers another difference", async () => {
    const store = serveQuantity(8);
    const client = fakeClient();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <CountStockForm part={filter} branchCode="DLA" client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const shelf = screen.getByLabelText(/^Counted on the shelf/);
    await user.type(shelf, "7");
    await waitFor(() => expect(systemLine()).toMatch(/8 pieces/));
    await openSelect(user, screen.getByRole("combobox", { name: /Reason for the difference/ }));
    await user.click(await screen.findByRole("option", { name: "Lost" }));

    store.quantity = 6;
    await act(() => queryClient.refetchQueries());
    expect(JSON.stringify(queryClient.getQueriesData({}))).toContain('"quantity":6');
    expect(systemLine()).toMatch(/8 pieces/);
    await user.clear(shelf);
    await user.type(shelf, "7");
    expect(document.querySelector("[data-slot=count-difference]")?.textContent).toMatch(/−1/);

    await user.click(screen.getByRole("button", { name: "Save the count" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).toMatchObject({ countedQuantity: 7, shownQuantity: 8, reasonCode: "LOST" });
  });

  it("shows the newest number when the store is read again before a count is typed", async () => {
    const store = serveQuantity(8);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <CountStockForm part={filter} branchCode="DLA" client={fakeClient()} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(JSON.stringify(queryClient.getQueriesData({}))).toContain('"quantity":8'));
    store.quantity = 6;
    await act(() => queryClient.refetchQueries());
    await userEvent.setup().type(screen.getByLabelText(/^Counted on the shelf/), "6");
    await waitFor(() => expect(systemLine()).toMatch(/6 pieces/));
  });

  it("sends nothing until it shows what the store holds, and offers to load it again", async () => {
    const store = serveQuantity(9);
    store.down = true;
    const client = open();
    expect(await screen.findByText("Could not load what the store holds. Check the connection, then try again.")).toBeTruthy();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Counted on the shelf/), "9");
    await user.click(screen.getByRole("button", { name: "Save the count" }));
    expect(await screen.findAllByText(/What the store holds is not shown yet/)).not.toHaveLength(0);
    expect(client.seen).toHaveLength(0);

    store.down = false;
    await user.click(screen.getByRole("button", { name: i18n.t("stock.parts.retry") }));
    await waitFor(() => expect(systemLine()).toMatch(/9 pieces/));
    await waitFor(() => expect(screen.queryByText(/What the store holds is not shown yet/)).toBeNull());
    await user.click(screen.getByRole("button", { name: "Save the count" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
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
      shownQuantity: 9,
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
