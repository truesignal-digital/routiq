// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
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
});
