// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import type { PartChoice } from "./PartForms.js";
import { OpeningStockForm, toRecordOpeningStockPayload } from "./OpeningStockForm.js";

const ITEM_ID = "11111111-1111-4111-8111-111111111111";

const filter: PartChoice = { id: ITEM_ID, name: "Filtre à huile", unit: "PIECE" };

async function fill(user: UserEvent) {
  await user.type(screen.getByLabelText("Quantity on the shelf"), "10");
  await user.type(screen.getByLabelText("Unit price"), "5000");
  // Leaving the price formats it ("5 000"), as a person moving on would.
  await user.tab();
}

describeCommandForm("OpeningStockForm", {
  command: "record-opening-stock",
  render: ({ client, onDismiss }) => <OpeningStockForm part={filter} branchCode="DLA" client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect((screen.getByLabelText(/^Part/) as HTMLInputElement).value).toBe("Filtre à huile");
    expect((screen.getByLabelText("Quantity on the shelf") as HTMLInputElement).value).toBe("");
    expect(screen.queryByLabelText("Supplier")).toBeNull();
    expect(screen.queryByLabelText("Payment method")).toBeNull();
  },
  fill,
  payload: {
    movementId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    itemId: ITEM_ID,
    branchCode: "DLA",
    quantity: 10,
    unitPriceMinor: 5000,
    economicDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
  },
  refusal: "STOCK_VALUATION_REFUSED",
});

describe("OpeningStockForm (owner decision 2026-12-15)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows the store value of the quantity at the unit price, and says nothing goes to Money", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <OpeningStockForm part={filter} branchCode="DLA" client={fakeClient()} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Nothing is recorded in Money/)).toBeTruthy();
    await fill(userEvent.setup());
    await waitFor(() =>
      expect(document.querySelector("[data-slot=opening-total]")?.textContent).toMatch(/50[\s,. ]?000/),
    );
  });

  it("carries the note only when given, trimmed", () => {
    const base = { itemId: ITEM_ID, branchCode: "DLA", quantity: 2, unitPriceMinor: 100, economicDate: "2026-12-15" };
    expect(toRecordOpeningStockPayload("m", base)).not.toHaveProperty("note");
    expect(toRecordOpeningStockPayload("m", { ...base, note: " Rayon B " })).toMatchObject({ movementId: "m", note: "Rayon B" });
  });
});
