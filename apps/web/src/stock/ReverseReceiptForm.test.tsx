// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { committed, describeCommandForm, fakeClient } from "../test/form-harness.js";
import { ReverseReceiptForm } from "./ReverseReceiptForm.js";

const RECEIPT_ID = "44444444-4444-4444-8444-444444444444";
const receipt = { id: RECEIPT_ID, partName: "Filtre à huile", quantity: 10, valueMinor: 50_000 };

describeCommandForm("ReverseReceiptForm", {
  command: "reverse-stock-receipt",
  render: ({ client, onDismiss }) => <ReverseReceiptForm receipt={receipt} client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect(screen.getByText(/Takes 10 × Filtre à huile back out of the store/)).toBeTruthy();
    expect(screen.queryByLabelText("Reason in your words")).toBeNull();
  },
  fill: async (user) => {
    await user.click(screen.getByLabelText("Entered twice"));
  },
  payload: {
    receiptMovementId: RECEIPT_ID,
    reversalMovementId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    reversalEntryId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    reasonCode: "ENTERED_TWICE",
  },
  refusal: "STOCK_RECEIPT_ALREADY_REVERSED",
});

describe("ReverseReceiptForm (#757)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  it("asks for words only for Other, and sends them", async () => {
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReverseReceiptForm receipt={receipt} client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("Other"));
    await user.click(screen.getByRole("button", { name: "Cancel receipt" }));
    expect(client.seen).toHaveLength(0);
    await user.type(screen.getByLabelText(/Reason in your words/), " Wrong supplier ");
    await user.click(screen.getByRole("button", { name: "Cancel receipt" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).toMatchObject({ reasonCode: "OTHER", reasonText: "Wrong supplier" });
  });

  describe("a store that no longer holds what the receipt brought in", () => {
    const identity = { username: "reverse-test", workspaceSlug: "reverse-test" };
    const ITEM_ID = "11111111-1111-4111-8111-111111111111";
    const STORE_ID = "22222222-2222-4222-8222-222222222222";
    afterEach(() => {
      vi.unstubAllGlobals();
      sessionStore.logout(identity);
    });

    /** The receipt went into STORE_ID, which now holds `quantity`; another store holds plenty. */
    function openWith(quantity: number | undefined, client = fakeClient()) {
      sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
      const stores = [
        { locationId: "33333333-3333-4333-8333-333333333333", quantity: 50 },
        ...(quantity === undefined ? [] : [{ locationId: STORE_ID, quantity }]),
      ];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: RequestInfo | URL) => {
          const body = String(url).includes("/v1/stock/movements/")
            ? { id: RECEIPT_ID, kind: "RECEIPT", evidence: [], item: { id: ITEM_ID }, location: { id: STORE_ID } }
            : { id: ITEM_ID, onHand: stores };
          return new Response(JSON.stringify(body), { status: 200 });
        }),
      );
      const queries = new QueryClient();
      render(
        <QueryClientProvider client={queries}>
          <ReverseReceiptForm receipt={receipt} client={client} onDismiss={vi.fn()} />
        </QueryClientProvider>,
      );
      return queries;
    }

    it.each([
      [4, "This receipt added 10, and the store's stock is now 4. Cancelling it puts the stock at -6."],
      [-1, "This receipt added 10, and the store's stock is now -1. Cancelling it puts the stock at -11."],
      [undefined, "This receipt added 10, and the store's stock is now 0. Cancelling it puts the stock at -10."],
    ])("holding %s, says where the balance goes before anything is sent", async (quantity, sentence) => {
      openWith(quantity);
      expect(await screen.findByText((shown) => shown.startsWith(sentence))).toBeTruthy();
    });

    it("says nothing when the store still holds it all", async () => {
      const queries = openWith(10);
      await waitFor(() => expect(queries.getQueryData(["ws", identity.workspaceSlug, "stock", "item", ITEM_ID])).toBeDefined());
      expect(screen.queryByText(/This receipt added/)).toBeNull();
    });

    it("says it again in the message after it, from the command's answer", async () => {
      const { toast } = await import("../components/ui/toast.js");
      const add = vi.spyOn(toast, "add");
      openWith(4, fakeClient(committed({ warnings: ["STOCK_NEGATIVE_BALANCE"] })));
      const user = userEvent.setup();
      await user.click(screen.getByLabelText("Entered twice"));
      await user.click(screen.getByRole("button", { name: "Cancel receipt" }));
      await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
      expect(JSON.stringify(add.mock.calls[0])).toContain(i18n.t("warnings.STOCK_NEGATIVE_BALANCE"));
      add.mockRestore();
    });
  });
});
