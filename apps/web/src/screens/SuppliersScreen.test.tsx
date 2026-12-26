// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Role } from "@routiq/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { committed, fakeClient } from "../test/form-harness.js";
import { SuppliersScreen } from "./SuppliersScreen.js";

const mocks = vi.hoisted(() => ({ toastAdd: vi.fn(), navigate: vi.fn() }));
vi.mock("@tanstack/react-router", async (original) => ({ ...(await original<object>()), useNavigate: () => mocks.navigate }));
vi.mock("@/components/ui/toast.js", () => ({ toast: { add: mocks.toastAdd } }));

const sessionIdentity = { username: "awa", workspaceSlug: "sotrafret" };
const GARAGE = "11111111-1111-4111-8111-111111111111";
const STATION = "22222222-2222-4222-8222-222222222222";

const ACTIVE = [
  { id: GARAGE, displayName: "Garage Tchinda", kind: "GARAGE", phone: "677 00 11 22", active: true, rowVersion: 3 },
  { id: STATION, displayName: "Total Bonabéri", kind: "FUEL_STATION", phone: null, active: true, rowVersion: 1 },
];
const RETIRED = { id: "33333333-3333-4333-8333-333333333333", displayName: "Pièces Mboppi", kind: "PARTS_SELLER", phone: null, active: false, rowVersion: 2 };

const asked: string[] = [];
let company = { active: ACTIVE, retired: [RETIRED] };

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
    enabledModules: ["CORE"],
    enabledPresets: ["TRUCKING"],
    timezone: "Africa/Douala",
  };
}

function renderAs(role: Role, client = fakeClient(committed())) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MeCtx.Provider value={me(role)}>
        <SuppliersScreen client={client} />
      </MeCtx.Provider>
    </QueryClientProvider>,
  );
  return { client, user: userEvent.setup() };
}

function rowMenu(name: string): HTMLElement | null {
  const row = screen.getByText(name).closest("tr");
  if (row === null) throw new Error(`No row for ${name}`);
  return within(row).queryByRole("button", { name: "Actions" });
}

beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));

beforeEach(() => {
  asked.length = 0;
  company = { active: ACTIVE, retired: [RETIRED] };
  vi.clearAllMocks();
  sessionStore.save({ ...sessionIdentity, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      asked.push(url);
      const params = new URL(url, "http://x").searchParams;
      const items = [...company.active, ...(params.get("includeInactive") === "true" ? company.retired : [])].filter(
        (supplier) =>
          (params.get("kind") === null || supplier.kind === params.get("kind")) &&
          (params.get("q") === null || supplier.displayName.toLowerCase().includes(params.get("q")!.toLowerCase())),
      );
      return new Response(JSON.stringify({ items, nextCursor: null }), { status: 200 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStore.logout(sessionIdentity);
  cleanup();
});

describe("Suppliers list (#754)", () => {
  it("lists each supplier with its name, kind and phone, and no word on a normal one", async () => {
    renderAs("FINANCE");
    expect(screen.getByRole("heading", { name: "Suppliers" })).toBeTruthy();
    const row = (await screen.findByText("Garage Tchinda")).closest("tr")!;
    expect(within(row).getByText("Garage")).toBeTruthy();
    expect(within(row).getByText("677 00 11 22")).toBeTruthy();
    expect(screen.queryByText("Active")).toBeNull();
    const station = screen.getByText("Total Bonabéri").closest("tr")!;
    expect(within(station).getByText("Fuel station")).toBeTruthy();
    expect(within(station).getByText("Not recorded")).toBeTruthy();
    expect(asked[0]).toBe("/v1/suppliers");
  });

  it("searches on the server and shows inactive suppliers only when asked", async () => {
    const { user } = renderAs("FINANCE");
    await screen.findByText("Garage Tchinda");
    expect(screen.queryByText("Pièces Mboppi")).toBeNull();

    await user.click(screen.getByRole("checkbox", { name: "Show inactive suppliers" }));
    const retired = (await screen.findByText("Pièces Mboppi")).closest("tr")!;
    expect(within(retired).getByText("Inactive")).toBeTruthy();
    expect(asked).toContain("/v1/suppliers?includeInactive=true");

    await user.type(screen.getByRole("searchbox", { name: "Search a name" }), "total");
    await waitFor(() => expect(asked).toContain("/v1/suppliers?q=total&includeInactive=true"));
    await waitFor(() => expect(screen.queryByText("Garage Tchinda")).toBeNull());
  });

  it("says a search found nobody, without calling the list empty", async () => {
    const { user } = renderAs("FINANCE");
    await screen.findByText("Garage Tchinda");
    await user.type(screen.getByRole("searchbox", { name: "Search a name" }), "zzz");
    expect(await screen.findByText("No supplier matches.")).toBeTruthy();
  });

  it("offers Direction the import from the list's menu, also while the list is empty, and Finance not", async () => {
    company = { active: [], retired: [] };
    const { user } = renderAs("DIRECTOR");
    expect(await screen.findByText(/No supplier yet/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "More options" }));
    await user.click(await screen.findByRole("menuitem", { name: "Import" }));
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/more/import", search: { kind: "SUPPLIERS" } });

    cleanup();
    renderAs("FINANCE");
    expect(await screen.findByText(/No supplier yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More options" })).toBeNull();
  });

  it("keeps the one button of the header on an empty list, with nothing to filter", async () => {
    company = { active: [], retired: [] };
    const { user } = renderAs("FINANCE");
    expect(await screen.findByText(/No supplier yet/)).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();

    await user.click(screen.getByRole("button", { name: "New supplier" }));
    expect(await screen.findByRole("dialog", { name: "New supplier" })).toBeTruthy();
  });

  it("opens New supplier in a dialog", async () => {
    const { user } = renderAs("CASHIER");
    await user.click(screen.getByRole("button", { name: "New supplier" }));
    expect(await screen.findByRole("dialog", { name: "New supplier" })).toBeTruthy();
  });

  it("lets Finance edit a supplier at its version", async () => {
    const { client, user } = renderAs("FINANCE");
    await screen.findByText("Garage Tchinda");
    await user.click(rowMenu("Garage Tchinda")!);
    await user.click(await screen.findByRole("menuitem", { name: "Edit supplier" }));
    const panel = await screen.findByRole("dialog", { name: "Edit supplier" });
    expect((within(panel).getByLabelText("Name") as HTMLInputElement).value).toBe("Garage Tchinda");
    await user.type(within(panel).getByLabelText("Name"), " Akwa");
    await user.click(within(panel).getByRole("button", { name: "Save supplier" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({
      name: "update-supplier",
      payload: { supplierId: GARAGE, displayName: "Garage Tchinda Akwa" },
      envelope: { expectedVersion: 3 },
    });
  });

  it("deactivates from the row menu at the row's version", async () => {
    const { client, user } = renderAs("DIRECTOR");
    await screen.findByText("Garage Tchinda");
    await user.click(rowMenu("Garage Tchinda")!);
    await user.click(await screen.findByRole("menuitem", { name: "Deactivate" }));

    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]).toMatchObject({
      name: "update-supplier",
      payload: { supplierId: GARAGE, active: false },
      envelope: { expectedVersion: 3 },
    });
    await waitFor(() =>
      expect(mocks.toastAdd).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success", title: "Supplier deactivated: Garage Tchinda" }),
      ),
    );
  });

  it.each<Role>(["CASHIER", "TECHNICIAN", "DRIVER"])("offers %s no edit, but lets them add a supplier", async (role) => {
    renderAs(role);
    await screen.findByText("Garage Tchinda");
    expect(rowMenu("Garage Tchinda")).toBeNull();
    expect(screen.getByRole("button", { name: "New supplier" })).toBeTruthy();
  });
});
