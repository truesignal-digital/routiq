// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { expect } from "vitest";
import { describeCommandForm } from "../test/form-harness.js";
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
