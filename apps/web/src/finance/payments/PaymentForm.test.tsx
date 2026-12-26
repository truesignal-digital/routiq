// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwedDetailResponse, Role } from "@routiq/contracts";
import { MeCtx } from "@/auth/me.js";
import { sessionStore } from "@/auth/store.js";
import { i18n } from "@/i18n/index.js";
import { workspaceToday } from "@/lib/workspace-day.js";
import { describeCommandForm, fakeClient } from "@/test/form-harness.js";
import { makeDetail, makeSettlement, SETTLEMENT_ID } from "@/test/settlements.js";
import { PaymentDialog, PaymentForm } from "./PaymentForm.js";

const session = { username: "clarisse", workspaceSlug: "ngwa" };
const today = workspaceToday("Africa/Douala");
const viewer = (role: Role) => ({ role, timezone: "Africa/Douala", enabledModules: ["CORE", "FINANCE"] }) as never;
const plain = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");

let detail: OwedDetailResponse;
beforeEach(() => {
  detail = makeDetail();
  sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal("fetch", async (url: string) =>
    url === `/v1/finance/owed/${SETTLEMENT_ID}` ? Response.json(detail) : new Response("{}", { status: 503 }),
  );
});
afterEach(() => {
  cleanup();
  sessionStore.logout(session);
  vi.unstubAllGlobals();
});

const owed = { kind: "GIVE" as const, amountMinor: 35_000 };
const amount = () => screen.getByLabelText("Amount") as HTMLInputElement;

describeCommandForm("PaymentForm", {
  command: { command: "record-payment", intent: "give" },
  render: ({ client, onDismiss }) => (
    <MeCtx.Provider value={viewer("CASHIER")}>
      <PaymentForm settlement={{ ...makeSettlement(), owed }} about="VH003 · Freins avant" client={client} onDismiss={onDismiss} />
    </MeCtx.Provider>
  ),
  opened: () => {
    expect(plain(screen.getByRole("dialog").textContent)).toMatch(/Give 35.000 FCFA to Hervé/);
    expect(plain(amount().value)).toBe("35 000");
    expect((screen.getByRole("radio", { name: "Cash" }) as HTMLInputElement).checked).toBe(true);
  },
  empty: async (user) => user.clear(amount()),
  fill: async (user) => {
    await user.clear(amount());
    await user.type(amount(), "20000");
    await user.tab();
  },
  payload: {
    paymentId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    settlementId: SETTLEMENT_ID,
    direction: "OUT",
    amountMinor: 20_000,
    currency: "XAF",
    method: "CASH",
    paidOn: today,
  },
  refusal: "PAYMENT_OVER_OWED",
});

describe("a payment (#891)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));

  const show = (role: Role, node: React.ReactNode) =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MeCtx.Provider value={viewer(role)}>{node}</MeCtx.Provider>
      </QueryClientProvider>,
    );

  it("refuses more than what is left, before sending", async () => {
    const client = fakeClient();
    const user = userEvent.setup();
    show("CASHIER", <PaymentForm settlement={{ ...makeSettlement(), owed }} client={client} onDismiss={vi.fn()} />);
    await user.clear(amount());
    await user.type(amount(), "36000");
    await user.click(screen.getByRole("button", { name: "Cash given" }));
    expect(await screen.findByText(/35.000 FCFA is left to settle\. Enter that or less\./)).toBeTruthy();
    expect(client.seen).toHaveLength(0);
  });

  it("takes money back in the other direction", async () => {
    const client = fakeClient();
    show(
      "CASHIER",
      <PaymentForm
        settlement={{ ...makeSettlement(), owed: { kind: "TAKE_BACK", amountMinor: 5_000 } }}
        client={client}
        onDismiss={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Cash received" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).toMatchObject({ direction: "IN", amountMinor: 5_000 });
  });

  it.each<[Role, boolean]>([
    ["CASHIER", false],
    ["FINANCE", true],
  ])("offers %s the bank only when they hold it", async (role, bank) => {
    const user = userEvent.setup();
    show(role, <PaymentForm settlement={{ ...makeSettlement(), owed: { kind: "PAY", amountMinor: 35_000 } }} onDismiss={vi.fn()} />);
    // A garage is paid many ways: nothing is chosen for them.
    if (!bank) {
      expect(screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).checked)).toEqual([false, false, false]);
      expect(screen.queryByRole("radio", { name: /Bank/ })).toBeNull();
      return;
    }
    const method = screen.getByRole("combobox", { name: "Payment method" });
    expect(method.textContent).not.toContain("Cash");
    await user.click(method);
    expect(await screen.findByRole("option", { name: /Bank/ })).toBeTruthy();
  });

  it("opens from a link on what is owed now", async () => {
    show("CASHIER", <PaymentDialog settlementId={SETTLEMENT_ID} onDismiss={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Cash given" })).toBeTruthy();
    expect(screen.getByText("VH003 · Freins avant")).toBeTruthy();
  });

  it("says somebody else confirms the money that concerns the reader", async () => {
    detail = makeDetail({ isYou: true, canPay: false });
    show("CASHIER", <PaymentDialog settlementId={SETTLEMENT_ID} onDismiss={vi.fn()} />);
    expect(await screen.findByText("This money concerns you: somebody else has to confirm.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cash given" })).toBeNull();
  });

  it("says it is settled when somebody paid meanwhile", async () => {
    detail = makeDetail({ owed: null, canPay: false, paidMinor: 35_000 });
    show("CASHIER", <PaymentDialog settlementId={SETTLEMENT_ID} onDismiss={vi.fn()} />);
    expect(await screen.findByText("Settled")).toBeTruthy();
  });
});
