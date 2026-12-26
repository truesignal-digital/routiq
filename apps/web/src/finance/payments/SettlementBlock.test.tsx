// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SettlementPayment, SettlementState } from "@routiq/contracts";
import { i18n } from "@/i18n/index.js";
import { makeSettlement, PAYMENT_ID } from "@/test/settlements.js";
import { SettlementBlock } from "./SettlementBlock.js";

const plain = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");
const payment = (over: Partial<SettlementPayment> = {}): SettlementPayment => ({
  id: PAYMENT_ID,
  direction: "OUT",
  amountMinor: 20_000,
  method: "CASH",
  reference: null,
  paidOn: "2026-12-21",
  countsOn: "2026-12-21",
  note: null,
  recordedBy: { principalId: null, displayName: "Clarisse", scope: "WORKSPACE" },
  recordedAt: "2026-12-21T08:00:00.000Z",
  reversesPaymentId: null,
  reasonCode: null,
  reasonText: null,
  cancelledByPaymentId: null,
  files: [],
  ...over,
});

function show(over: Partial<SettlementState> = {}): string {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <SettlementBlock settlement={makeSettlement(over)} />
    </QueryClientProvider>,
  );
  return plain(container.textContent);
}

describe("SettlementBlock (#891)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  it("says who paid and what is left, with one button for who may pay", () => {
    const text = show();
    expect(text).toMatch(/Give 35.000 FCFA to Hervé/);
    expect(text).toContain("Paid by Hervé with their own money");
    expect(screen.getByRole("button", { name: /^Give 35.000.FCFA$/ })).toBeTruthy();
  });

  it("speaks to the person concerned, who cannot pay themselves", () => {
    expect(show({ isYou: true, canPay: false })).toMatch(/The cash desk owes you 35.000 FCFA/);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("states what is left, as no order, to a reader who cannot pay it", () => {
    const text = show({
      paidBy: "NOT_PAID",
      party: { kind: "NAME", name: "Garage Akwa" },
      owed: { kind: "PAY", amountMinor: 15_000 },
      canPay: false,
    });
    expect(text).toMatch(/Left to pay: 15.000 FCFA/);
    expect(text).toContain("Garage Akwa");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lists a part payment, and what is still left", () => {
    const text = show({
      paidBy: "NOT_PAID",
      party: { kind: "NAME", name: "Garage Akwa" },
      paidMinor: 20_000,
      owed: { kind: "PAY", amountMinor: 15_000 },
      payments: [payment()],
      canCancelPayments: true,
    });
    expect(text).toMatch(/Pay 15.000 FCFA to Garage Akwa/);
    expect(text).toMatch(/Given on .* · Cash.*20.000 FCFA/);
    expect(text).toContain("Recorded by Clarisse");
    expect(screen.getByRole("button", { name: "Cancel payment" })).toBeTruthy();
  });

  it("shows the sum behind what is to take back", () => {
    const text = show({
      paidBy: "CASH_DESK",
      cashGivenMinor: 50_000,
      costMinor: 37_000,
      owed: { kind: "TAKE_BACK", amountMinor: 13_000 },
    });
    expect(text).toMatch(/Take back 13.000 FCFA from Hervé/);
    expect(text).toMatch(/Cost 37.000 FCFA · already paid out 50.000 FCFA/);
  });

  it("leaves the button to the page that already offers the payment", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SettlementBlock settlement={makeSettlement()} payElsewhere />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Give 35.000 FCFA to Hervé/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps a cancelled payment on the page, with its reason, and offers no second cancel", () => {
    const reversal = payment({
      id: "88888888-8888-4888-8888-888888888889",
      direction: "OUT",
      amountMinor: -20_000,
      reversesPaymentId: PAYMENT_ID,
      reasonCode: "ENTERED_TWICE",
    });
    const text = show({ payments: [payment({ cancelledByPaymentId: reversal.id }), reversal], canCancelPayments: true });
    expect(text).toContain("Cancelled: ");
    expect(text.match(/Given on/g)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Cancel payment" })).toBeNull();
  });

  it.each<[string, Partial<SettlementState>]>([
    ["The cost waits for approval", { owed: null, waitingMinor: 35_000, costMinor: 0 }],
    ["Settled", { owed: null, paidMinor: 35_000 }],
    ["Nothing to settle", { owed: null, costMinor: 0 }],
  ])("says %s, never as a debt", (words, over) => {
    expect(show(over)).toContain(words);
    expect(screen.queryByRole("button", { name: /^Give 35.000.FCFA$/ })).toBeNull();
  });
});
