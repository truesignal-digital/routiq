// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { committed, describeCommandForm, fakeClient } from "../test/form-harness.js";
import type { PartChoice } from "./PartForms.js";
import { ReceivePartsForm, toReceiveStockPayload } from "./ReceivePartsForm.js";

const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const filter: PartChoice = { id: ITEM_ID, name: "Filtre à huile", unit: "PIECE" };

async function fill(user: UserEvent) {
  await user.type(screen.getByLabelText("Quantity"), "10");
  await user.type(screen.getByLabelText("Unit price"), "5000");
  await user.type(screen.getByLabelText("Supplier"), " Auto Pièces Akwa ");
}

describeCommandForm("ReceivePartsForm", {
  command: "receive-stock",
  render: ({ client, onDismiss }) => (
    <ReceivePartsForm part={filter} branchCode="DLA" client={client} onDismiss={onDismiss} />
  ),
  opened: () => {
    expect((screen.getByLabelText(/^Part/) as HTMLInputElement).value).toBe("Filtre à huile");
    expect((screen.getByLabelText("Quantity") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Supplier") as HTMLInputElement).value).toBe("");
  },
  fill,
  payload: {
    movementId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    entryId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    itemId: ITEM_ID,
    branchCode: "DLA",
    quantity: 10,
    unitPriceMinor: 5000,
    economicDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    supplierName: "Auto Pièces Akwa",
    paymentMethod: "CASH",
  },
  refusal: "STOCK_VALUATION_REFUSED",
});

describe("ReceivePartsForm (#757)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  it("shows the total of the quantity at the unit price", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReceivePartsForm part={filter} branchCode="DLA" client={fakeClient()} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    await fill(userEvent.setup());
    await waitFor(() =>
      expect(document.querySelector("[data-slot=receipt-total]")?.textContent).toMatch(/50[\s,. ]?000/),
    );
  });

  it("says the invoice waits in Money when the expense is above the band", async () => {
    const { toast } = await import("../components/ui/toast.js");
    const toasts = vi.spyOn(toast, "add");
    const onDismiss = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReceivePartsForm
          part={filter}
          branchCode="DLA"
          client={fakeClient(committed({ recordStatus: "RECEIVED", children: [{ entityType: "financial_entry", id: "e1", status: "SUBMITTED", warnings: [] }] }))}
          onDismiss={onDismiss}
        />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Receive the parts" }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalled());
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Parts received. The invoice waits for approval in Money." }),
    );
    toasts.mockRestore();
  });

  it("carries the warranty and payment reference only when given", () => {
    const ids = { movementId: "m", entryId: "e" };
    const base = {
      itemId: ITEM_ID,
      branchCode: "DLA",
      quantity: 2,
      unitPriceMinor: 100,
      economicDate: "2026-12-01",
      supplierName: " Akwa ",
      paymentMethod: "MOMO" as const,
      invoice: [],
    };
    expect(toReceiveStockPayload(ids, base)).not.toHaveProperty("warrantyEndDate");
    expect(
      toReceiveStockPayload(ids, { ...base, warrantyEndDate: "2027-06-01", warrantyKmLimit: 20000, paymentReference: " MP-1 " }),
    ).toMatchObject({ supplierName: "Akwa", warrantyEndDate: "2027-06-01", warrantyKmLimit: 20000, paymentReference: "MP-1" });
  });
});
