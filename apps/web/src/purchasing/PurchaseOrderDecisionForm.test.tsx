// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { purchaseOrder } from "../test/purchase-order.js";
import { PurchaseOrderDecisionForm, type PurchaseOrderDecision } from "./PurchaseOrderDecisionForm.js";

const order = purchaseOrder();
const version = { orderId: order.id, revisionId: order.revisionId };

describeCommandForm("PurchaseOrderDecisionForm, rejecting", {
  command: "reject-purchase-order",
  render: ({ client, onDismiss }) => (
    <PurchaseOrderDecisionForm order={order} decision="reject" client={client} onDismiss={onDismiss} />
  ),
  opened: () => {
    const facts = document.querySelector("[data-slot=order-decision-facts]")?.textContent;
    expect(facts).toContain("Garage Akwa");
    expect(facts).toMatch(/50\D000/);
    expect(screen.getByText(/Hervé Nkoulou sees your reason/)).toBeTruthy();
  },
  fill: (user) => user.type(screen.getByLabelText("Reason for rejecting"), " Too expensive "),
  payload: { ...version, reason: "Too expensive" },
});

describe("PurchaseOrderDecisionForm", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  async function decide(decision: PurchaseOrderDecision, button: string, text?: { label: string; words: string }) {
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PurchaseOrderDecisionForm order={order} decision={decision} client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    if (text !== undefined) await user.type(screen.getByLabelText(text.label), text.words);
    await user.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({ name: `${decision}-purchase-order`, envelope: { expectedVersion: 2 } });
    return client.seen[0]!.payload;
  }

  it("approves the version shown, with a note only when one is written", async () => {
    expect(await decide("approve", "Approve the order")).toEqual(version);
    cleanup();
    const note = { label: "Note (optional)", words: "Before Friday" };
    expect(await decide("approve", "Approve the order", note)).toEqual({ ...version, note: "Before Friday" });
  });

  it("self-approves without asking for words", async () => {
    expect(await decide("self-approve", "Approve my own order")).toEqual(version);
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("cancels the order, not a version of it", async () => {
    const reason = { label: "Reason for cancelling", words: "Bought elsewhere" };
    expect(await decide("cancel", "Cancel the order", reason)).toEqual({ orderId: order.id, reason: "Bought elsewhere" });
  });
});
