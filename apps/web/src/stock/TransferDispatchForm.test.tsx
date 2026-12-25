// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { transferOrder } from "../test/transfer-order.js";
import { today } from "./transfer-count.js";
import { TransferDispatchForm } from "./TransferDispatchForm.js";

const transfer = transferOrder({ status: "APPROVED" });
const uuid = expect.stringMatching(/^[0-9a-f-]{36}$/);
const quantity = (name: RegExp) => screen.getByLabelText<HTMLInputElement>(name);

describeCommandForm("TransferDispatchForm", {
  command: "dispatch-transfer",
  render: ({ client, onDismiss }) => <TransferDispatchForm transfer={transfer} client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect(quantity(/Filtre à huile/).value).toBe("10");
    expect(quantity(/Pneu/).value).toBe("4");
    expect(screen.getByText("Approved: 10. In the store: 25")).toBeTruthy();
  },
  empty: async (user) => {
    await user.clear(quantity(/Filtre à huile/));
    await user.clear(quantity(/Pneu/));
  },
  // The tyres stay: a line at 0 is not sent.
  fill: async (user) => {
    await user.clear(quantity(/Pneu/));
    await user.type(quantity(/Pneu/), "0");
  },
  payload: {
    transferId: transfer.id,
    economicDate: today(),
    lines: [{ lineKey: transfer.lines[0]!.lineKey, movementId: uuid, quantity: 10 }],
  },
});

describe("TransferDispatchForm, when the store has less than approved", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  /** The approved 10 filters and 4 tyres, with what the store holds now. */
  function open(filters: number, tyres: number) {
    const [first, second] = transfer.lines;
    const short = {
      ...transfer,
      lines: [
        { ...first!, sourceOnHand: filters },
        { ...second!, sourceOnHand: tyres },
      ],
    };
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TransferDispatchForm transfer={short} client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Dispatch" });
    return { client, submit, user: userEvent.setup() };
  }
  const notice = () => document.querySelector("[data-slot=transfer-shortage]")?.textContent ?? null;

  it("starts from what the store holds and says what stays behind", async () => {
    const { client, submit, user } = open(6, 9);
    expect(quantity(/Filtre à huile/).value).toBe("6");
    expect(quantity(/Pneu/).value).toBe("4");
    expect(notice()).toContain("Some units will not be sent");
    expect(notice()).toContain("Filtre à huile: 6 of 10 leave, 4 stay");
    expect(notice()).not.toContain("Pneu");
    await user.click(submit);
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({ payload: { lines: [{ quantity: 6 }, { quantity: 4 }] } });
  });

  it("refuses more than the store holds, and more than was approved", async () => {
    const { client, submit, user } = open(6, 9);
    await user.clear(quantity(/Filtre à huile/));
    await user.type(quantity(/Filtre à huile/), "7");
    await user.clear(quantity(/Pneu/));
    await user.type(quantity(/Pneu/), "5");
    await user.click(submit);
    expect((await screen.findAllByText(/The store holds only 6/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/No more than the approved quantity: 4/).length).toBeGreaterThan(0);
    expect(client.seen).toHaveLength(0);
  });

  it("counts a line the storekeeper lowers as staying behind", async () => {
    const { user } = open(25, 9);
    expect(notice()).toBeNull();
    await user.clear(quantity(/Pneu/));
    await user.type(quantity(/Pneu/), "1");
    await waitFor(() => expect(notice()).toContain("Pneu 315/80: 1 of 4 leaves, 3 stay"));
  });

  it("cannot dispatch when the store has nothing left", () => {
    const { submit } = open(0, -2);
    expect(screen.getByText("The store has none of these items")).toBeTruthy();
    expect(notice()).toContain("Filtre à huile: none of 10 leave, 10 stay");
    expect(submit.disabled || submit.getAttribute("aria-disabled") === "true").toBe(true);
  });
});
