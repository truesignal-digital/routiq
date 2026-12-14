// @vitest-environment jsdom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Role } from "@routiq/contracts";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { committed, fakeClient } from "../test/form-harness.js";
import { SupplierPicker, type PickedSupplier } from "./SupplierPicker.js";

const sessionIdentity = { username: "awa", workspaceSlug: "sotrafret" };
const TOTAL = "11111111-1111-4111-8111-111111111111";
const TRADEX = "22222222-2222-4222-8222-222222222222";

const SUPPLIERS = [
  { id: TOTAL, displayName: "Total Bonabéri", kind: "FUEL_STATION", phone: null, active: true, rowVersion: 1 },
  { id: TRADEX, displayName: "Tradex Akwa", kind: "FUEL_STATION", phone: null, active: true, rowVersion: 1 },
];

function me(role: Role): MeContext {
  return {
    workspaceId: "00000000-0000-4000-8000-000000000001",
    principalId: "00000000-0000-4000-8000-000000000002",
    principalType: "HUMAN",
    membershipId: "00000000-0000-4000-8000-000000000003",
    displayName: "Awa Njoya",
    workspaceName: "Sotrafret",
    role,
    branchScope: "ALL",
    enabledModules: ["CORE", "FINANCE"],
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
  };
}

const asked: string[] = [];

function Host({ client, onPicked, role }: { client: ReturnType<typeof fakeClient>; onPicked: (s: PickedSupplier | undefined) => void; role: Role }) {
  const [value, setValue] = useState<string>();
  return (
    <MeCtx.Provider value={me(role)}>
      <SupplierPicker
        ariaLabel="Supplier"
        value={value}
        onChange={(supplier) => {
          setValue(supplier?.id);
          onPicked(supplier);
        }}
        defaultKind="GARAGE"
        client={client}
      />
    </MeCtx.Provider>
  );
}

function open(role: Role = "CASHIER", client = fakeClient()) {
  const onPicked = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Host client={client} onPicked={onPicked} role={role} />
    </QueryClientProvider>,
  );
  return { client, onPicked, user: userEvent.setup() };
}

beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));

beforeEach(() => {
  asked.length = 0;
  sessionStore.save({ ...sessionIdentity, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      asked.push(url);
      const q = new URL(url, "http://x").searchParams.get("q")?.toLowerCase();
      const items = SUPPLIERS.filter((supplier) => q === undefined || supplier.displayName.toLowerCase().includes(q));
      return new Response(JSON.stringify({ items, nextCursor: null }), { status: 200 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStore.logout(sessionIdentity);
  cleanup();
});

describe("SupplierPicker (#754)", () => {
  it("asks the server for active suppliers matching what is typed, and picks one", async () => {
    const { onPicked, user } = open();
    await user.click(screen.getByRole("combobox", { name: "Supplier" }));
    expect(await screen.findByRole("option", { name: /Tradex Akwa/ })).toBeTruthy();

    await user.type(screen.getByRole("searchbox", { name: "Search a supplier" }), "total");
    await waitFor(() => expect(asked).toContain("/v1/suppliers?q=total"));
    await waitFor(() => expect(screen.queryByRole("option", { name: /Tradex Akwa/ })).toBeNull());
    // Inactive suppliers stay out of the picker: it never asks for them.
    expect(asked.some((url) => url.includes("includeInactive"))).toBe(false);

    await user.click(screen.getByRole("option", { name: /Total Bonabéri/ }));
    expect(onPicked).toHaveBeenCalledWith({ id: TOTAL, displayName: "Total Bonabéri" });
    expect(screen.getByRole("combobox", { name: "Supplier" }).textContent).toContain("Total Bonabéri");
  });

  it("creates the typed supplier in place and hands it back picked", async () => {
    const { client, onPicked, user } = open("DRIVER", fakeClient(committed()));
    await user.click(screen.getByRole("combobox", { name: "Supplier" }));
    await user.type(screen.getByRole("searchbox", { name: "Search a supplier" }), "Garage Ngando");
    await user.click(await screen.findByRole("button", { name: "Create supplier “Garage Ngando”" }));

    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Garage Ngando");
    await user.click(screen.getByRole("radio", { name: "Parts seller" }));
    await user.click(screen.getByRole("button", { name: "Add supplier" }));

    await waitFor(() => expect(onPicked).toHaveBeenCalledOnce());
    expect(client.seen[0]).toMatchObject({
      name: "register-supplier",
      version: 1,
      payload: { displayName: "Garage Ngando", kind: "PARTS_SELLER" },
    });
    const { supplierId } = client.seen[0]!.payload as { supplierId: string };
    expect(onPicked).toHaveBeenCalledWith({ id: supplierId, displayName: "Garage Ngando" });
    expect(screen.getByRole("combobox", { name: "Supplier" }).textContent).toContain("Garage Ngando");
  });

  it("says why a creation was refused and keeps the step open", async () => {
    const { onPicked, user } = open("CASHIER", fakeClient({ ok: false, code: "PARTY_NAME_TAKEN" }));
    await user.click(screen.getByRole("combobox", { name: "Supplier" }));
    await user.type(screen.getByRole("searchbox", { name: "Search a supplier" }), "Total");
    await user.click(await screen.findByRole("button", { name: "Create supplier “Total”" }));
    await user.click(screen.getByRole("button", { name: "Add supplier" }));

    expect(await screen.findByText(/A supplier with this name already exists/)).toBeTruthy();
    expect(onPicked).not.toHaveBeenCalled();
  });
});
