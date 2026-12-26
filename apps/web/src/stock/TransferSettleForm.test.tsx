// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { describeCommandForm } from "../test/form-harness.js";
import { transferInTransit } from "../test/transfer-order.js";
import { today } from "./transfer-count.js";
import { TransferSettleForm } from "./TransferSettleForm.js";

const transfer = transferInTransit();
const uuid = expect.stringMatching(/^[0-9a-f-]{36}$/);

describeCommandForm("TransferSettleForm", {
  command: "settle-transfer-discrepancy",
  render: ({ client, onDismiss }) => <TransferSettleForm transfer={transfer} client={client} onDismiss={onDismiss} />,
  opened: () => expect(screen.getByLabelText<HTMLInputElement>("Quantity").value).toBe("3"),
  fill: async (user) => {
    await user.click(screen.getByRole("radio", { name: "Pneu 315/80" }));
    // The other item brings its own missing units.
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Quantity").value).toBe("4"));
    await user.click(screen.getByRole("radio", { name: "Lost" }));
    await user.type(screen.getByLabelText("Reason"), "Fell off the truck");
  },
  payload: {
    transferId: transfer.id,
    settlementId: uuid,
    movementId: uuid,
    entryId: uuid,
    lineKey: transfer.lines[1]!.lineKey,
    outcome: "LOST",
    quantity: 4,
    reason: "Fell off the truck",
    economicDate: today(),
  },
});
