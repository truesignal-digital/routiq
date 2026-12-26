// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetWarrantyRead } from "@routiq/contracts";
import { supplierRow } from "../test/supplier.js";
import { ASSET_ID, historyItem } from "./test/fixtures.js";
import { closeVehicle, openVehicle } from "./test/harness.js";

vi.mock("../commands/instance.js", async () => {
  const { createCommandClient } = await import("../commands/client.js");
  const { CommandStatusStore } = await import("../commands/store.js");
  const { sessionStore } = await import("../auth/store.js");
  const commandStatusStore = new CommandStatusStore();
  return {
    commandStatusStore,
    commandClient: createCommandClient({
      store: commandStatusStore,
      getToken: () => sessionStore.getToken(),
      fetchImpl: (input, init) => globalThis.fetch(input, init),
    }),
  };
});

afterEach(async () => {
  cleanup();
  await closeVehicle();
});

const DETAILS = `/assets/${ASSET_ID}/details`;
const WARRANTY_ID = "00000000-0000-4000-8000-0000000a0001";
const REPLACED_ID = "00000000-0000-4000-8000-0000000a0002";
const SUPPLIER = supplierRow({ id: "00000000-0000-4000-8000-0000000a0011", displayName: "Concession Akwa" });

function warranty(overrides: Partial<AssetWarrantyRead> = {}): AssetWarrantyRead {
  return {
    id: WARRANTY_ID,
    startDate: "2026-01-01",
    endDate: "2027-12-31",
    kmLimit: 100_000,
    supplier: { id: SUPPLIER.id, name: SUPPLIER.displayName },
    note: "Engine and gearbox",
    state: "IN_FORCE",
    kmUnknown: false,
    endReason: null,
    supersedesWarrantyId: null,
    supersededByWarrantyId: null,
    createdAt: "2026-01-02T08:00:00.000Z",
    artifacts: [],
    ...overrides,
  };
}

const card = async () =>
  (await screen.findByRole("heading", { name: "Warranties" })).closest<HTMLElement>('[data-slot="card"]')!;

async function openWarranty(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(await card()).getByRole("button", { name: /Concession Akwa/ }));
  const panel = await screen.findByRole("dialog");
  // The record's own code arrives after the panel opens.
  await within(panel).findByText("Warranty ends");
  return panel;
}

describe("a vehicle's warranties", () => {
  it("shows nothing for a vehicle with none", async () => {
    const { recorded } = await openVehicle(DETAILS, { role: "ADMIN" });
    await screen.findByRole("button", { name: "Edit details" });
    await waitFor(() => expect(recorded.requests.some(({ url }) => url.pathname.endsWith("/warranties"))).toBe(true));
    expect(screen.queryByRole("heading", { name: "Warranties" })).toBeNull();
  });

  it("says where each one stands and leaves out the versions that were replaced", async () => {
    await openVehicle(DETAILS, {
      role: "ADMIN",
      warranties: [
        warranty({ id: "00000000-0000-4000-8000-0000000a0003", state: "KM_PASSED", supplier: { id: SUPPLIER.id, name: "Atelier Bassa" } }),
        warranty({ kmUnknown: true, supersedesWarrantyId: REPLACED_ID }),
        warranty({ id: REPLACED_ID, state: null, supersededByWarrantyId: WARRANTY_ID, endDate: "2026-06-30" }),
        warranty({ id: "00000000-0000-4000-8000-0000000a0004", state: "ENDED", createdAt: "2026-12-20T10:00:00.000Z" }),
      ],
    });
    const rows = within(await card()).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[2]!.textContent).toContain("Ended on 20 December 2026");
    expect(rows[0]!.textContent).toContain("Concession Akwa");
    expect(rows[0]!.textContent).toContain("In force");
    expect(rows[0]!.textContent).toMatch(/Until 31 December 2027 or 100\s000 km, whichever comes first/);
    expect(rows[0]!.textContent).toContain("No km reading yet: only the dates count.");
    expect(rows[1]!.textContent).toContain("Km limit passed");
  });

  it("records a warranty with the supplier picked from the list", async () => {
    const { recorded } = await openVehicle(DETAILS, { role: "FINANCE", suppliers: [SUPPLIER] });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More actions" }));
    const actions = await screen.findByRole("dialog", { name: "All actions" });
    await user.click(within(actions).getByRole("button", { name: /Add a warranty/ }));
    const panel = await screen.findByRole("dialog", { name: /Add a warranty/ });
    await user.click(within(panel).getByRole("combobox", { name: "Supplier" }));
    await user.click(await screen.findByRole("option", { name: /Concession Akwa/ }));
    await user.type(within(panel).getByLabelText("Warranty starts"), "01/01/2026{Tab}");
    await user.type(within(panel).getByLabelText("Warranty ends"), "31/12/2025{Tab}");
    await user.click(within(panel).getByRole("button", { name: "Save the warranty" }));
    expect(await within(panel).findByText("The end cannot be before the start.")).toBeTruthy();
    expect(recorded.commands).toEqual([]);

    await user.clear(within(panel).getByLabelText("Warranty ends"));
    await user.type(within(panel).getByLabelText("Warranty ends"), "31/12/2027{Tab}");
    await user.type(within(panel).getByRole("textbox", { name: /Km limit/ }), "100000");
    await user.click(within(panel).getByRole("button", { name: "Save the warranty" }));
    await waitFor(() => expect(recorded.commands).toHaveLength(1));
    expect(recorded.commands[0]!.name).toBe("record-warranty");
    expect(recorded.commands[0]!.body.payload).toEqual({
      warrantyId: expect.any(String),
      assetId: ASSET_ID,
      supplierId: SUPPLIER.id,
      startDate: "2026-01-01",
      endDate: "2027-12-31",
      kmLimit: 100_000,
    });
  });

  it("corrects one by replacing it, starting from its terms", async () => {
    const { recorded } = await openVehicle(DETAILS, { role: "ADMIN", warranties: [warranty()] });
    const user = userEvent.setup();
    await user.click(within(await openWarranty(user)).getByRole("button", { name: "Correct the warranty" }));
    const supplier = await screen.findByRole("combobox", { name: "Supplier" });
    const panel = screen.getByRole("dialog");
    expect(supplier.textContent).toContain("Concession Akwa");
    const limit = within(panel).getByRole("textbox", { name: /Km limit/ });
    await user.clear(limit);
    await user.type(limit, "120000");
    await user.click(within(panel).getByRole("button", { name: "Save the correction" }));
    await waitFor(() => expect(recorded.commands).toHaveLength(1));
    expect(recorded.commands[0]!.body.payload).toMatchObject({
      supersedesWarrantyId: WARRANTY_ID,
      supplierId: SUPPLIER.id,
      startDate: "2026-01-01",
      endDate: "2027-12-31",
      kmLimit: 120_000,
      note: "Engine and gearbox",
    });
    expect(recorded.commands[0]!.body.payload["warrantyId"]).not.toBe(WARRANTY_ID);
  });

  it("ends one early, with the reason", async () => {
    const { recorded } = await openVehicle(DETAILS, { role: "ADMIN", warranties: [warranty()] });
    const user = userEvent.setup();
    await user.click(within(await openWarranty(user)).getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "End the warranty" }));
    await user.type(await screen.findByRole("textbox", { name: "Reason for ending it" }), "Repaired elsewhere");
    const panel = screen.getByRole("dialog");
    await user.click(within(panel).getByRole("button", { name: "End the warranty" }));
    await waitFor(() => expect(recorded.commands).toHaveLength(1));
    expect(recorded.commands[0]!.name).toBe("end-warranty");
    expect(recorded.commands[0]!.body.payload).toEqual({
      warrantyId: expect.any(String),
      assetId: ASSET_ID,
      endsWarrantyId: WARRANTY_ID,
      reason: "Repaired elsewhere",
    });
  });

  it("says why one past its km limit no longer covers the vehicle, and offers only a correction", async () => {
    await openVehicle(DETAILS, { role: "ADMIN", warranties: [warranty({ state: "KM_PASSED" })] });
    const panel = await openWarranty(userEvent.setup());
    expect(within(panel).getByText(/^The truck has passed 100\s000 km: this warranty no longer covers it\.$/)).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Correct the warranty" })).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "End the warranty" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("lets a technician read one and offers no change", async () => {
    await openVehicle(DETAILS, { role: "TECHNICIAN", warranties: [warranty({ kmUnknown: true })] });
    const panel = await openWarranty(userEvent.setup());
    expect(within(panel).getByText(/No km reading yet, so only the dates count/)).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Correct the warranty" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "End the warranty" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("never asks for them on behalf of a cashier", async () => {
    const { recorded } = await openVehicle(DETAILS, { role: "CASHIER", warranties: [warranty()] });
    await waitFor(() => expect(recorded.requests.some(({ url }) => url.pathname === `/v1/assets/${ASSET_ID}`)).toBe(true));
    expect(recorded.requests.some(({ url }) => url.pathname.endsWith("/warranties"))).toBe(false);
  });

  it("says in its record when one was stopped", async () => {
    const ended = warranty({ state: "ENDED", endReason: "Repaired elsewhere", createdAt: "2026-12-20T10:00:00.000Z" });
    await openVehicle(DETAILS, { role: "ADMIN", warranties: [ended] });
    await userEvent.setup().click(within(await card()).getByRole("button", { name: /Concession Akwa/ }));
    const panel = await screen.findByRole("dialog");
    expect((await within(panel).findByText("Ended on")).parentElement!.textContent).toContain("20 December 2026");
    expect(within(panel).getByText("Planned end").parentElement!.textContent).toContain("31 December 2027");
  });

  it("does not say \"until\" in the history of one that was stopped", async () => {
    await openVehicle(`/assets/${ASSET_ID}/history`, {
      role: "ADMIN",
      warranties: [warranty({ state: "ENDED", endReason: "Repaired elsewhere" })],
      history: [
        historyItem({
          eventType: "warranty.ended",
          kind: "LIFECYCLE",
          subject: { entityType: "vehicle_warranty", id: WARRANTY_ID, number: null },
          params: { supplierName: "Concession Akwa", endDate: "2027-12-31", kmLimit: 100_000 },
        }),
      ],
    });
    const story = await screen.findByTestId("history-story");
    expect(story.textContent).toContain("Sali ended the warranty from Concession Akwa");
    expect(story.textContent).not.toContain("until");
  });

  it("names the supplier and the end in the history, and opens the warranty from there", async () => {
    await openVehicle(`/assets/${ASSET_ID}/history`, {
      role: "ADMIN",
      warranties: [warranty()],
      history: [
        historyItem({
          eventType: "warranty.recorded",
          kind: "LIFECYCLE",
          subject: { entityType: "vehicle_warranty", id: WARRANTY_ID, number: null },
          params: { supplierName: "Concession Akwa", endDate: "2027-12-31", kmLimit: 100_000 },
        }),
      ],
    });
    const story = await screen.findByTestId("history-story");
    expect(story.textContent).toMatch(/Sali added a warranty from Concession Akwa until 31 December 2027 or 100\s000 km/);
    await userEvent.setup().click(within(story).getByRole("button", { name: "Open Warranty" }));
    expect(await within(await screen.findByRole("dialog")).findByText("Warranty ends")).toBeTruthy();
  });
});
