// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { describeCommandForm } from "../test/form-harness.js";
import { remainingOf, ReturnPartsForm, type ReturnableIssue } from "./ReturnPartsForm.js";

const ISSUE_ID = "88888888-8888-4888-8888-888888888888";
const issue: ReturnableIssue = {
  id: ISSUE_ID,
  item: { id: "11111111-1111-4111-8111-111111111111", name: "Filtre à huile", unit: "PIECE" },
  issued: 3,
  returned: 1,
  target: "WO-0007",
};

describeCommandForm("ReturnPartsForm", {
  command: "return-stock",
  render: ({ client, onDismiss }) => <ReturnPartsForm issue={issue} client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect(screen.getByText(/Filtre à huile back to the store from WO-0007/)).toBeTruthy();
    expect(screen.getByText("Still out: 2 pieces")).toBeTruthy();
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText(/^Quantity/), "2");
  },
  payload: {
    movementId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    entryId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    issueMovementId: ISSUE_ID,
    quantity: 2,
    economicDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
  },
  refusal: "STOCK_RETURN_EXCEEDS_ISSUE",
});

describe("ReturnPartsForm (#758)", () => {
  it("returns at most what is still out", () => {
    expect(remainingOf({ issued: 3, returned: 1 })).toBe(2);
    expect(remainingOf({ issued: 3, returned: 3 })).toBe(0);
  });
});
