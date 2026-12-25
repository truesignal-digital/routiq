// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InventoryItemDetail } from "@routiq/contracts";
import { MeCtx, type MeContext } from "../auth/me.js";
import { sessionStore } from "../auth/store.js";
import { i18n } from "../i18n/index.js";
import { describeCommandForm, fakeClient } from "../test/form-harness.js";
import { IssuePartsForm, storeBalance, toIssueStockPayload, type IssueTarget } from "./IssuePartsForm.js";
import type { PartChoice } from "./PartForms.js";

const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const ASSET_ID = "22222222-2222-4222-8222-222222222222";
const WORK_ORDER_ID = "33333333-3333-4333-8333-333333333333";
const filter: PartChoice = { id: ITEM_ID, name: "Filtre à huile", unit: "PIECE" };
const vehicle: IssueTarget = { kind: "vehicle", assetId: ASSET_ID, label: "LT 123 AB", branchCode: "DLA" };

describeCommandForm("IssuePartsForm", {
  command: "issue-stock",
  render: ({ client, onDismiss }) => <IssuePartsForm target={vehicle} part={filter} client={client} onDismiss={onDismiss} />,
  opened: () => {
    expect(screen.getByText("LT 123 AB")).toBeTruthy();
    expect((screen.getByLabelText(/^Item/) as HTMLInputElement).value).toBe("Filtre à huile");
    expect((screen.getByLabelText(/^Quantity/) as HTMLInputElement).value).toBe("");
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText(/^Quantity/), "2");
  },
  payload: {
    movementId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    entryId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    itemId: ITEM_ID,
    quantity: 2,
    economicDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    assetId: ASSET_ID,
  },
  refusal: "WORK_ORDER_NOT_OPEN",
});

const identity = { username: "issue-test", workspaceSlug: "issue-test" };
const detail: InventoryItemDetail = {
  id: ITEM_ID,
  name: "Filtre à huile",
  unit: "PIECE",
  category: null,
  minimumQuantity: null,
  active: true,
  rowVersion: 1,
  onHand: [
    { locationId: "44444444-4444-4444-8444-444444444444", locationName: "Magasin principal", branchId: "55555555-5555-4555-8555-555555555555", branchCode: "DLA", quantity: 3 },
    { locationId: "66666666-6666-4666-8666-666666666666", locationName: "Magasin principal", branchId: "77777777-7777-4777-8777-777777777777", branchCode: "YDE", quantity: 40 },
  ],
};

describe("IssuePartsForm (#758)", () => {
  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => {
    sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify(detail), { status: 200 }))));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
  });

  it("shows the balance of the vehicle's branch store and warns when the issue goes below it, then still sends", async () => {
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <IssuePartsForm target={vehicle} part={filter} client={client} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("In store: 3 pieces")).toBeTruthy();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Quantity/), "3");
    expect(document.querySelector("[data-slot=issue-below-balance]")).toBeNull();
    await user.clear(screen.getByLabelText(/^Quantity/));
    await user.type(screen.getByLabelText(/^Quantity/), "5");
    await waitFor(() =>
      expect(document.querySelector("[data-slot=issue-below-balance]")?.textContent).toMatch(/holds 3.*balance to -2/),
    );
    await user.click(screen.getByRole("button", { name: "Take the items out" }));
    await waitFor(() => expect(client.seen).toHaveLength(1));
    expect(client.seen[0]?.payload).toMatchObject({ quantity: 5, assetId: ASSET_ID });
  });

  it.each([
    ["2", "2 pieces taken out: Filtre à huile. 1 left in the store."],
    ["5", "5 pieces taken out: Filtre à huile. The store's balance is now -2: count the shelf."],
  ])("says what was taken out and what is left, taking %s of 3", async (typed, title) => {
    const { toast } = await import("../components/ui/toast.js");
    const toasts = vi.spyOn(toast, "add");
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <IssuePartsForm target={vehicle} part={filter} client={fakeClient()} onDismiss={vi.fn()} />
      </QueryClientProvider>,
    );
    await screen.findByText("In store: 3 pieces");
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Quantity/), typed);
    await user.click(screen.getByRole("button", { name: "Take the items out" }));
    await waitFor(() => expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ title })));
    toasts.mockRestore();
  });

  it("offers no new item where items leave the store: it would hold none of them", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ items: [], nextCursor: null }))));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MeCtx.Provider value={technician}>
          <IssuePartsForm target={vehicle} client={fakeClient()} onDismiss={vi.fn()} />
        </MeCtx.Provider>
      </QueryClientProvider>,
    );
    await userEvent.setup().type(screen.getByRole("combobox", { name: /^Item/ }), "Courroie");
    expect(await screen.findByText(/No item/)).toBeTruthy();
    expect(screen.queryByText(/Create item/)).toBeNull();
  });

  it("names the work order, not the vehicle, when issuing to a work order", () => {
    const payload = toIssueStockPayload(
      { movementId: "m", entryId: "e" },
      { kind: "work-order", workOrderId: WORK_ORDER_ID, label: "WO-0007", branchCode: "DLA" },
      { itemId: ITEM_ID, quantity: 2, economicDate: "2026-12-14" },
    );
    expect(payload).toEqual({ movementId: "m", entryId: "e", itemId: ITEM_ID, quantity: 2, economicDate: "2026-12-14", workOrderId: WORK_ORDER_ID });
  });

  it("counts only the store of the vehicle's branch, and 0 where it has none", () => {
    expect(storeBalance(detail.onHand, "DLA")).toBe(3);
    expect(storeBalance(detail.onHand, "BFS")).toBe(0);
    expect(storeBalance(undefined, "DLA")).toBeUndefined();
  });
});

const technician: MeContext = {
  workspaceId: "11111111-1111-4111-8111-111111111119",
  principalId: "22222222-2222-4222-8222-222222222229",
  principalType: "HUMAN",
  membershipId: "33333333-3333-4333-8333-333333333339",
  role: "TECHNICIAN",
  branchScope: "ALL",
  enabledModules: ["CORE", "ASSETS", "FINANCE", "MAINTENANCE", "INVENTORY"],
  enabledPresets: ["TRUCKING"],
  timezone: "Africa/Douala",
  displayName: "Hervé Nkoulou",
  workspaceName: "Sotrafret",
};
const truck = {
  id: ASSET_ID,
  assetCode: "DLA-T-001",
  registrationNumber: "LT 123 AB",
  manufacturer: "Mercedes",
  model: "Actros",
  lifecycleStatus: "IN_SERVICE",
  grounded: false,
  rowVersion: 1,
  category: { code: "TRUCK", labelFr: "Camion", labelEn: "Truck" },
  branch: { code: "DLA", name: "Douala" },
};
const repair = (id: string, number: number, description: string) => ({ id, number, description, status: "APPROVED" });
const brakes = repair(WORK_ORDER_ID, 7, "Freins avant");
const gearbox = repair("33333333-3333-4333-8333-333333333334", 9, "Boîte de vitesses");

const sent = { movementId: expect.any(String), entryId: expect.any(String), itemId: ITEM_ID, quantity: 2, economicDate: expect.any(String) };

type User = ReturnType<typeof userEvent.setup>;
async function pick(user: User) {
  await user.click(screen.getByRole("combobox", { name: "Vehicle" }));
  await user.click(await screen.findByRole("option", { name: /DLA-T-001/ }));
}
async function fillAndWait(user: User) {
  await user.type(screen.getByLabelText(/^Quantity/), "2");
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Take the items out" });
  await waitFor(() => expect(button.disabled).toBe(false));
}

describe("IssuePartsForm opened without a vehicle", () => {
  /** The repairs in progress the server answers with; undefined is a failed read. */
  let repairs: ReturnType<typeof repair>[] | undefined;
  let asked: URLSearchParams[];

  beforeAll(() => i18n.changeLanguage("en"));
  afterAll(() => i18n.changeLanguage("fr-CM"));
  beforeEach(() => {
    repairs = [];
    asked = [];
    sessionStore.save({ ...identity, token: "token", expiresAt: "2099-01-01T00:00:00Z" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const { pathname, searchParams } = new URL(input, "http://test");
        const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
        if (pathname === "/v1/assets") return json({ items: [truck], nextCursor: null });
        if (pathname.startsWith("/v1/inventory-items/")) return json(detail);
        if (pathname === "/v1/work-orders") {
          asked.push(searchParams);
          if (repairs !== undefined) return json({ items: repairs, nextCursor: null });
        }
        return new Response("{}", { status: 503 });
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
  });

  async function openAndPick(me = technician) {
    const client = fakeClient();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MeCtx.Provider value={me}>
          <IssuePartsForm part={filter} client={client} onDismiss={vi.fn()} />
        </MeCtx.Provider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await pick(user);
    return { client, user };
  }
  async function send(user: User) {
    await fillAndWait(user);
    await user.click(screen.getByRole("button", { name: "Take the items out" }));
  }

  it("asks which vehicle, and nothing more when no repair is in progress on it", async () => {
    const { client, user } = await openAndPick();
    // The balance of the store of the picked vehicle's own branch.
    expect(await screen.findByText("In store: 3 pieces")).toBeTruthy();
    await send(user);
    await waitFor(() => expect(client.seen[0]?.payload).toEqual({ ...sent, assetId: ASSET_ID }));
    expect(screen.queryByRole("group", { name: /What is it for/ })).toBeNull();
    expect(asked.at(-1)?.get("status")).toBe("APPROVED");
    expect(asked.at(-1)?.get("assetId")).toBe(ASSET_ID);
  });

  it("puts the item on the repair in progress unless the person says otherwise", async () => {
    repairs = [brakes];
    const { client, user } = await openAndPick();
    const choice = await screen.findByRole<HTMLInputElement>("radio", { name: "Repair WO-0007: Freins avant" });
    await waitFor(() => expect(choice.checked).toBe(true));
    await send(user);
    await waitFor(() => expect(client.seen[0]?.payload).toEqual({ ...sent, workOrderId: WORK_ORDER_ID }));
  });

  it("puts the item on the vehicle when the person says it is not for the repair", async () => {
    repairs = [brakes];
    const { client, user } = await openAndPick();
    await user.click(await screen.findByRole("radio", { name: "The vehicle, no repair" }));
    await send(user);
    await waitFor(() => expect(client.seen[0]?.payload).toEqual({ ...sent, assetId: ASSET_ID }));
  });

  it("chooses nothing between two repairs, and asks before sending", async () => {
    repairs = [gearbox, brakes];
    const { client, user } = await openAndPick();
    await screen.findByRole("radio", { name: "Repair WO-0009: Boîte de vitesses" });
    expect(screen.getAllByRole<HTMLInputElement>("radio").some((radio) => radio.checked)).toBe(false);
    await send(user);
    expect(client.seen).toHaveLength(0);
    await user.click(screen.getByRole("radio", { name: "Repair WO-0007: Freins avant" }));
    await user.click(screen.getByRole("button", { name: "Take the items out" }));
    await waitFor(() => expect(client.seen[0]?.payload).toEqual({ ...sent, workOrderId: WORK_ORDER_ID }));
  });

  it("says so when the repairs could not be read, and still sends to the vehicle", async () => {
    repairs = undefined;
    const { client, user } = await openAndPick();
    expect(await screen.findByText(/repairs in progress on this vehicle could not be read/)).toBeTruthy();
    await send(user);
    await waitFor(() => expect(client.seen[0]?.payload).toEqual({ ...sent, assetId: ASSET_ID }));
  });

  it("never asks about repairs while Maintenance is off", async () => {
    repairs = [brakes];
    const { client, user } = await openAndPick({ ...technician, enabledModules: ["CORE", "ASSETS", "FINANCE", "INVENTORY"] });
    await send(user);
    await waitFor(() => expect(client.seen[0]?.payload).toEqual({ ...sent, assetId: ASSET_ID }));
    expect(asked).toEqual([]);
  });

  // Last: it leaves the language French.
  describeCommandForm("IssuePartsForm with no vehicle given", {
    command: "issue-stock",
    render: ({ client, onDismiss }) => (
      <MeCtx.Provider value={technician}>
        <IssuePartsForm part={filter} client={client} onDismiss={onDismiss} />
      </MeCtx.Provider>
    ),
    opened: () => {
      const [first] = document.querySelectorAll('[data-slot="kit-label"]');
      expect(first?.textContent).toBe("Vehicle");
    },
    fill: async (user) => {
      await pick(user);
      await fillAndWait(user);
    },
    payload: { ...sent, assetId: ASSET_ID },
    refusal: "WORK_ORDER_NOT_OPEN",
  });
});
