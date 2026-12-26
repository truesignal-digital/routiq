// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/index.js";
import { describeCommandForm, fakeClient } from "@/test/form-harness.js";
import { CancelPaymentForm } from "./CancelPaymentForm.js";

const payment = { id: "88888888-8888-4888-8888-888888888888", amountMinor: 20_000 };
const sent = {
  reversalPaymentId: expect.stringMatching(/^[0-9a-f-]{36}$/),
  originalPaymentId: payment.id,
};

afterEach(cleanup);

describeCommandForm("CancelPaymentForm", {
  command: "reverse-payment",
  render: ({ client, onDismiss }) => (
    <CancelPaymentForm payment={payment} currency="XAF" client={client} onDismiss={onDismiss} />
  ),
  opened: () => {
    expect((screen.getByRole("dialog").textContent ?? "").replace(/\s/g, " ")).toContain("20 000 FCFA");
    expect(screen.getAllByRole("radio").some((radio) => (radio as HTMLInputElement).checked)).toBe(false);
    expect(screen.getByRole("button", { name: "Keep payment" })).toBeTruthy();
  },
  fill: (user) => user.click(screen.getByRole("radio", { name: "Entered twice" })),
  payload: { ...sent, reasonCode: "ENTERED_TWICE" },
});

describe("cancelling a payment for another reason (#891)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));

  function open() {
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CancelPaymentForm payment={payment} currency="XAF" client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    return { client, user: userEvent.setup() };
  }
  const submit = () => screen.getByRole("button", { name: "Cancel payment" });
  const other = () => screen.getByRole("radio", { name: i18n.t("reasonCodes.OTHER") });

  it("asks for words, then sends them", async () => {
    const { client, user } = open();
    await user.click(other());
    await user.click(submit());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/^Say why/)));
    expect(client.seen).toHaveLength(0);

    await user.type(screen.getByLabelText(/^Say why/), "The money went to the wrong person");
    await user.click(submit());
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).toEqual({
      ...sent,
      reasonCode: "OTHER",
      reasonText: "The money went to the wrong person",
    });
  });

  it("leaves the words behind when another reason is picked", async () => {
    const { client, user } = open();
    await user.click(other());
    await user.type(screen.getByLabelText(/^Say why/), "wrong");
    await user.click(screen.getByRole("radio", { name: "Entered twice" }));
    await user.click(submit());
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).toEqual({ ...sent, reasonCode: "ENTERED_TWICE" });
  });
});
