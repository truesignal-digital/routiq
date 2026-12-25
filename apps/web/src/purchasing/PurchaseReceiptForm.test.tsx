// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { purchaseOrder } from "../test/purchase-order.js";
import { PurchaseReceiptForm } from "./PurchaseReceiptForm.js";

const uuid = expect.stringMatching(/^[0-9a-f-]{36}$/);
const date = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);
const [filters] = purchaseOrder().lines;
const pads = {
  ...filters!,
  lineKey: "66666666-6666-4666-8666-666666666667",
  lineNo: 2,
  item: { id: "11111111-1111-4111-8111-111111111112", name: "Plaquettes de frein", unit: "SET" as const },
  quantity: 2,
};
const tires = {
  ...filters!,
  lineKey: "66666666-6666-4666-8666-666666666668",
  lineNo: 3,
  item: { id: "11111111-1111-4111-8111-111111111113", name: "Pneu 315/80", unit: "PIECE" as const },
  quantity: 4,
  receivedQuantity: 4,
};
const order = purchaseOrder({ status: "APPROVED", delivery: "PARTIAL", lines: [{ ...filters!, receivedQuantity: 2 }, pads, tires] });

const line = (name: string) => within(screen.getByRole("group", { name }));
async function retype(user: UserEvent, field: HTMLElement, value: string) {
  await user.clear(field);
  if (value !== "") await user.type(field, value);
}

describeCommandForm("PurchaseReceiptForm", {
  command: "receive-purchase-order",
  render: ({ client, onDismiss }) => <PurchaseReceiptForm order={order} client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect(document.querySelector("[data-slot=receipt-order]")?.textContent).toMatch(/Garage Akwa.*PO-0004/);
    expect(line("Filtre à huile").getByLabelText<HTMLInputElement>("Put in the store").value).toBe("8");
    expect(line("Plaquettes de frein").getByLabelText<HTMLInputElement>("Put in the store").value).toBe("2");
    expect(screen.queryByRole("group", { name: "Pneu 315/80" })).toBeNull();
  },
  empty: async (user) => {
    await retype(user, line("Filtre à huile").getByLabelText("Put in the store"), "");
    await retype(user, line("Plaquettes de frein").getByLabelText("Put in the store"), "");
  },
  fill: async (user) => {
    await retype(user, line("Filtre à huile").getByLabelText("Put in the store"), "7");
    await user.type(line("Filtre à huile").getByLabelText("Not accepted"), "1");
    await user.click(await line("Filtre à huile").findByRole("radio", { name: "Damaged" }));
    await retype(user, line("Plaquettes de frein").getByLabelText("Put in the store"), "0");
    await user.type(line("Plaquettes de frein").getByLabelText("Not accepted"), "2");
    await user.click(await line("Plaquettes de frein").findByRole("radio", { name: "Wrong item" }));
    await user.type(screen.getByLabelText("Delivery note number"), "BL-331");
  },
  payload: {
    orderId: order.id,
    receiptId: uuid,
    entryId: uuid,
    economicDate: date,
    deliveryNoteNumber: "BL-331",
    lines: [{ lineKey: filters!.lineKey, movementId: uuid, quantity: 7 }],
    refusals: [
      { lineKey: filters!.lineKey, quantity: 1, reason: "DAMAGED" },
      { lineKey: pads.lineKey, quantity: 2, reason: "WRONG_ITEM" },
    ],
  },
});

describe("PurchaseReceiptForm", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  function open() {
    const client = fakeClient();
    const queries = new QueryClient();
    render(
      <QueryClientProvider client={queries}>
        <PurchaseReceiptForm order={order} client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    return { client, queries, user: userEvent.setup(), submit: () => screen.getByRole("button", { name: "Put in the store" }) };
  }

  it("receives everything still expected in one press", async () => {
    const { client, user, submit } = open();
    await user.click(submit());
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).toEqual({
      orderId: order.id,
      receiptId: uuid,
      entryId: uuid,
      economicDate: date,
      lines: [
        { lineKey: filters!.lineKey, movementId: uuid, quantity: 8 },
        { lineKey: pads.lineKey, movementId: uuid, quantity: 2 },
      ],
      refusals: [],
    });
  });

  it.each([
    ["8", "Delivery received. Everything ordered has arrived."],
    ["7", "Delivery received. 1 unit is still expected."],
  ])("says what is still to come after %s of 8 filters", async (accepted, title) => {
    const { toast } = await import("../components/ui/toast.js");
    const toasts = vi.spyOn(toast, "add");
    const { user, submit } = open();
    await retype(user, line("Filtre à huile").getByLabelText("Put in the store"), accepted);
    await user.click(submit());
    await waitFor(() => expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ title })));
    toasts.mockRestore();
  });

  it("refreshes Money too: the delivery is received and not invoiced there", async () => {
    const { queries, user, submit } = open();
    const overview = ["ws", undefined, "finance", "overview"];
    queries.setQueryData(overview, {});
    await user.click(submit());
    await waitFor(() => expect(queries.getQueryState(overview)?.isInvalidated).toBe(true));
  });

  it("asks why something was not accepted before it sends", async () => {
    const { client, user, submit } = open();
    await user.type(line("Filtre à huile").getByLabelText("Not accepted"), "1");
    await user.click(submit());
    expect((await screen.findAllByText("Say why it was not accepted.")).length).toBeGreaterThan(0);
    expect(client.seen).toHaveLength(0);
  });
});
