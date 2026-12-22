// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { transferOrder } from "../test/transfer-order.js";
import { TransferDecisionForm, type TransferDecision } from "./TransferDecisionForm.js";

const transfer = transferOrder();

describeCommandForm("TransferDecisionForm, rejecting", {
  command: "reject-transfer-order",
  render: ({ client, onDismiss }) => (
    <TransferDecisionForm transfer={transfer} decision="reject" client={client} onDismiss={onDismiss} />
  ),
  opened: () => {
    expect(document.querySelector("[data-slot=transfer-facts]")?.textContent).toContain("Douala → Yaoundé");
    expect(screen.getByText(/Hervé Nkoulou sees your reason/)).toBeTruthy();
  },
  fill: (user) => user.type(screen.getByLabelText("Reason for rejecting"), " Needed here "),
  payload: { transferId: transfer.id, reason: "Needed here" },
});

describe("TransferDecisionForm", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  async function decide(decision: TransferDecision, button: string, text?: { label: string; words: string }) {
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TransferDecisionForm transfer={transfer} decision={decision} client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    if (text !== undefined) await user.type(screen.getByLabelText(text.label), text.words);
    await user.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({ name: `${decision}-transfer-order`, envelope: { expectedVersion: 2 } });
    return client.seen[0]!.payload;
  }

  it("approves, with a note only when one is written", async () => {
    expect(await decide("approve", "Approve the transfer")).toEqual({ transferId: transfer.id });
    cleanup();
    const note = { label: "Note (optional)", words: "Before Friday" };
    expect(await decide("approve", "Approve the transfer", note)).toEqual({
      transferId: transfer.id,
      note: "Before Friday",
    });
  });

  it("cancels with a reason", async () => {
    const reason = { label: "Reason for cancelling", words: "Bought in Yaoundé" };
    expect(await decide("cancel", "Cancel the transfer", reason)).toEqual({
      transferId: transfer.id,
      reason: "Bought in Yaoundé",
    });
  });
});
