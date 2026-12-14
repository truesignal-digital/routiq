// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SupplierListItem } from "@routiq/contracts";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { EditSupplierForm, RegisterSupplierForm } from "./SupplierForms.js";

const SUPPLIER_ID = "11111111-1111-4111-8111-111111111111";

const garage: SupplierListItem = {
  id: SUPPLIER_ID,
  displayName: "Garage Tchinda",
  kind: "GARAGE",
  phone: "677 00 11 22",
  active: true,
  rowVersion: 4,
};

describeCommandForm("RegisterSupplierForm", {
  command: "register-supplier",
  render: ({ client, onDismiss }) => <RegisterSupplierForm client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("");
    expect(screen.getAllByRole("radio").every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText("Name"), "Total Bonabéri");
    await user.click(screen.getByLabelText("Fuel station"));
    await user.type(screen.getByLabelText("Phone"), "699 12 34 56");
  },
  payload: {
    supplierId: expect.any(String),
    displayName: "Total Bonabéri",
    kind: "FUEL_STATION",
    phone: "699 12 34 56",
  },
  refusal: "PARTY_NAME_TAKEN",
});

describeCommandForm("EditSupplierForm", {
  command: "update-supplier",
  render: ({ client, onDismiss }) => <EditSupplierForm supplier={garage} client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Garage Tchinda");
    expect((screen.getByLabelText("Garage") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Active") as HTMLInputElement).checked).toBe(true);
  },
  empty: async (user) => {
    await user.clear(screen.getByLabelText("Name"));
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText("Name"), " Bonabéri");
    await user.clear(screen.getByLabelText("Phone"));
  },
  payload: {
    supplierId: SUPPLIER_ID,
    displayName: "Garage Tchinda Bonabéri",
    kind: "GARAGE",
    phone: null,
    active: true,
  },
  refusal: "PARTY_NAME_TAKEN",
});

describe("EditSupplierForm", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  it("deactivates at the version on screen, so a stale list cannot overwrite a newer change", async () => {
    const client = fakeClient();
    const onDone = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditSupplierForm supplier={garage} client={client} onDone={onDone} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();

    await user.click(screen.getByLabelText("Inactive"));
    await user.click(screen.getByRole("button", { name: "Save supplier" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({
      name: "update-supplier",
      version: 1,
      payload: { supplierId: SUPPLIER_ID, active: false },
      envelope: { expectedVersion: 4 },
    });
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });
});
