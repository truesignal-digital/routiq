// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { expect } from "vitest";
import { describeCommandForm } from "../test/form-harness.js";
import { transferInTransit } from "../test/transfer-order.js";
import { today } from "./transfer-count.js";
import { TransferArrivalForm } from "./TransferArrivalForm.js";

const transfer = transferInTransit();
const uuid = expect.stringMatching(/^[0-9a-f-]{36}$/);
const quantity = (name: RegExp) => screen.getByLabelText<HTMLInputElement>(name);

describeCommandForm("TransferArrivalForm", {
  command: "confirm-transfer-arrival",
  render: ({ client, onDismiss }) => <TransferArrivalForm transfer={transfer} client={client} onDismiss={onDismiss} />,
  opened: () => {
    // Prefilled with what is still on the road, not with what was dispatched.
    expect(quantity(/Filtre à huile/).value).toBe("3");
    expect(quantity(/Pneu/).value).toBe("4");
  },
  empty: async (user) => {
    await user.clear(quantity(/Filtre à huile/));
    await user.clear(quantity(/Pneu/));
  },
  fill: async (user) => {
    await user.clear(quantity(/Pneu/));
    await user.type(quantity(/Pneu/), "2");
  },
  payload: {
    transferId: transfer.id,
    confirmationId: uuid,
    sourceEntryId: uuid,
    destinationEntryId: uuid,
    economicDate: today(),
    lines: [
      { lineKey: transfer.lines[0]!.lineKey, movementId: uuid, quantity: 3 },
      { lineKey: transfer.lines[1]!.lineKey, movementId: uuid, quantity: 2 },
    ],
  },
});
