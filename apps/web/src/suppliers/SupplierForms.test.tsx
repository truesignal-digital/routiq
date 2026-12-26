// @vitest-environment jsdom
import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { SUPPLIER_TYPES, supplierRow } from "../test/supplier.js";
import { EditSupplierForm, RegisterSupplierForm } from "./SupplierForms.js";

const SUPPLIER_ID = "11111111-1111-4111-8111-111111111111";

const garage = supplierRow({ id: SUPPLIER_ID, displayName: "Garage Tchinda", phone: "677 00 11 22", rowVersion: 4 });
const sessionIdentity = { username: "awa", workspaceSlug: "sotrafret" };

beforeEach(() => {
  sessionStore.save({ ...sessionIdentity, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ categories: SUPPLIER_TYPES })),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStore.logout(sessionIdentity);
});

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;

describeCommandForm("RegisterSupplierForm", {
  command: "register-supplier",
  version: 2,
  render: ({ client, onDismiss }) => <RegisterSupplierForm client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect(field("Name").value).toBe("");
    expect(field("Type").value).toBe("");
    expect(screen.getByRole("button", { name: /More details/ }).getAttribute("aria-expanded")).toBe("false");
  },
  fill: async (user) => {
    await user.type(field("Name"), "Total Bonabéri");
    await user.type(field("Type"), "fuel");
    await user.click(await screen.findByRole("option", { name: "Fuel station" }));
    await user.type(field("Phone"), "699 12 34 56");
  },
  payload: {
    supplierId: expect.any(String),
    displayName: "Total Bonabéri",
    type: { code: "FUEL_STATION" },
    phone: "699 12 34 56",
  },
  refusal: "PARTY_NAME_TAKEN",
});

describeCommandForm("EditSupplierForm", {
  command: "update-supplier",
  version: 2,
  render: ({ client, onDismiss }) => <EditSupplierForm supplier={garage} client={client} onDismiss={onDismiss} />,
  opened: async () => {
    expect(field("Name").value).toBe("Garage Tchinda");
    await waitFor(() => expect(field("Type").value).toBe("Garage"));
    expect(field("Active").checked).toBe(true);
  },
  empty: async (user) => {
    await user.clear(field("Name"));
  },
  fill: async (user) => {
    await user.type(field("Name"), " Bonabéri");
    await user.clear(field("Phone"));
  },
  // Only what changed: an emptied phone is cleared, the type and status are left out.
  payload: { supplierId: SUPPLIER_ID, displayName: "Garage Tchinda Bonabéri", phone: null },
  refusal: "PARTY_NAME_TAKEN",
});

function show(form: ReactElement) {
  render(<QueryClientProvider client={new QueryClient()}>{form}</QueryClientProvider>);
  return userEvent.setup();
}

describe("a new supplier (#888)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  it("adds a type the company does not have yet, and what is known of the contact", async () => {
    const client = fakeClient();
    const user = show(<RegisterSupplierForm client={client} onDismiss={vi.fn()} />);
    await user.type(field("Name"), "Pneus Express");
    await user.type(field("Type"), "Tyre dealer");
    await user.click(await screen.findByRole("option", { name: "Add “Tyre dealer”" }));
    expect(field("Type").value).toBe("Tyre dealer");
    await user.click(screen.getByRole("button", { name: /More details/ }));
    await user.type(field("Contact person"), "Mme Ngo");
    await user.type(field("Town"), "Douala");
    await user.type(field("Where to find it"), "Behind the Total station");
    await user.click(screen.getByRole("button", { name: "Add supplier" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).toEqual({
      supplierId: expect.any(String),
      displayName: "Pneus Express",
      type: { label: "Tyre dealer" },
      contactName: "Mme Ngo",
      town: "Douala",
      locationNote: "Behind the Total station",
    });
  });

  it("offers the type it has instead of a second one, whatever the case, accents or language", async () => {
    const user = show(<RegisterSupplierForm client={fakeClient()} onDismiss={vi.fn()} />);
    await user.type(field("Type"), "VENDEUR DE PIECES");
    expect(await screen.findByRole("option", { name: "Parts seller" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /^Add/ })).toBeNull();
  });

  it("points at an email that is not one, inside the folded details", async () => {
    const client = fakeClient();
    const user = show(<RegisterSupplierForm client={client} onDismiss={vi.fn()} />);
    await user.type(field("Name"), "Pneus Express");
    await user.type(field("Type"), "gar{Enter}");
    await user.click(screen.getByRole("button", { name: /More details/ }));
    await user.type(field("Email"), "ngo@");
    await user.click(screen.getByRole("button", { name: "Add supplier" }));
    await waitFor(() => expect(field("Email").getAttribute("aria-invalid")).toBe("true"));
    expect(client.seen).toHaveLength(0);
  });
});

describe("EditSupplierForm", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  afterEach(cleanup);

  it("has nothing to save until something changes, spaces aside (#826)", async () => {
    const user = show(<EditSupplierForm supplier={garage} client={fakeClient()} onDismiss={vi.fn()} />);
    const save = () => screen.getByRole("button", { name: "Save supplier" }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    await user.type(field("Name"), "  ");
    expect(save().disabled).toBe(true);
    await user.type(field("Name"), "Akwa");
    expect(save().disabled).toBe(false);
  });

  it("keeps showing a type the company no longer offers", async () => {
    const retired = { code: "BAKERY", labelFr: "Boulangerie", labelEn: "Bakery" };
    show(<EditSupplierForm supplier={{ ...garage, kind: "BAKERY", type: retired }} client={fakeClient()} onDismiss={vi.fn()} />);
    await waitFor(() => expect(field("Type").value).toBe("Bakery"));
  });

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
      version: 2,
      payload: { supplierId: SUPPLIER_ID, active: false },
      envelope: { expectedVersion: 4 },
    });
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });
});
