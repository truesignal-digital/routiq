// @vitest-environment jsdom
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { latestModelYear, type Role } from "@routiq/contracts";
import { ALL_MODULES, ASSET_ID, asset, historyItem } from "./test/fixtures.js";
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

async function startEditing(options: Parameters<typeof openVehicle>[1] = { role: "ADMIN" }) {
  const recorded = await openVehicle(DETAILS, options);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Edit details" }));
  await screen.findByRole("button", { name: "Save details" });
  return { recorded, user };
}

const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;

describe("the Details card's edit mode", () => {
  it("turns the same card's descriptive values into inputs and leaves the rest as text", async () => {
    const { recorded, user } = await startEditing();
    expect(field("Plate").value).toBe("LT 482 AB");
    expect(field("Make").value).toBe("Mercedes-Benz");
    expect(field("Model").value).toBe("Actros 2644");
    expect(field("Year").value).toBe("2019");
    expect(field("Chassis number").value).toBe("WDB9634031L123456");
    expect(field("Axle count").value).toBe("3");
    expect(field("Body type").value).toBe("Tautliner");
    expect(screen.getByRole("button", { name: "Date bought" }).textContent).toContain("1 Mar 2024");
    // Fleet code, class and the whole "Right now" column stay text.
    expect(screen.queryByRole("textbox", { name: "Fleet code" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Type" })).toBeNull();
    expect(screen.getByText("VH003", { selector: "span.font-medium" })).toBeTruthy();
    expect(screen.getByText("Changed through its own actions")).toBeTruthy();
    expect(screen.getByText("Sali since 1 August 2026")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit details" })).toBeNull();

    await user.type(field("Plate"), " X");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("button", { name: "Edit details" })).toBeTruthy();
    expect(screen.getByText("LT 482 AB", { selector: "dd" })).toBeTruthy();
    expect(recorded.commands).toEqual([]);
  });

  it("saves only what changed, against the version on screen, and returns to the card", async () => {
    const { recorded, user } = await startEditing({
      role: "ADMIN",
      assetReads: [asset(), asset({ registrationNumber: "LT 132 AB", rowVersion: 5 })],
    });
    await user.clear(field("Plate"));
    await user.type(field("Plate"), "  LT 132 AB ");
    await user.clear(field("Tonnage (t)"));
    await user.type(field("Tonnage (t)"), "26,5");
    await user.click(screen.getByRole("button", { name: "Save details" }));

    await waitFor(() => expect(recorded.commands).toHaveLength(1));
    const [command] = recorded.commands;
    expect(command?.name).toBe("update-asset-details");
    expect(command?.body.envelope["expectedVersion"]).toBe(4);
    expect(command?.body.payload).toEqual({
      assetId: ASSET_ID,
      registrationNumber: "LT 132 AB",
      customValues: { tonnageCapacity: 26.5 },
    });
    expect(await screen.findByText("Truck details saved.")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Edit details" })).toBeTruthy();
    expect(await screen.findByText("LT 132 AB", { selector: "dd" })).toBeTruthy();
  });

  it("records the fuel type from the list and the tank size, and shows both on the card (#766)", async () => {
    const { recorded, user } = await startEditing({
      role: "ADMIN",
      assetReads: [
        asset(),
        asset({ fuelType: { code: "DIESEL", labelFr: "Gasoil", labelEn: "Diesel" }, tankLitres: 400, rowVersion: 5 }),
      ],
    });
    const fuelType = screen.getByRole("combobox", { name: "Fuel type" });
    expect(fuelType.textContent).toContain("Not recorded");
    await user.click(fuelType);
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      "Not recorded",
      "Diesel",
      "Petrol",
      "Other",
    ]);
    await user.click(screen.getByRole("option", { name: "Diesel" }));
    expect(field("Tank size (litres)").getAttribute("inputmode")).toBe("numeric");
    await user.type(field("Tank size (litres)"), "400");
    await user.click(screen.getByRole("button", { name: "Save details" }));

    await waitFor(() => expect(recorded.commands).toHaveLength(1));
    expect(recorded.commands[0]?.body.version).toBe(2);
    expect(recorded.commands[0]?.body.payload).toEqual({ assetId: ASSET_ID, fuelTypeCode: "DIESEL", tankLitres: 400 });
    expect(await screen.findByText("Diesel", { selector: "dd" })).toBeTruthy();
    expect(screen.getByText(/^400\sL$/, { selector: "dd" })).toBeTruthy();
  });

  it("clears both again, and keeps a fuel type the company has turned off since (#766)", async () => {
    const { recorded, user } = await startEditing({
      role: "ADMIN",
      asset: asset({ fuelType: { code: "GPL", labelFr: "GPL", labelEn: "LPG" }, tankLitres: 400 }),
    });
    const fuelType = screen.getByRole("combobox", { name: "Fuel type" });
    expect(fuelType.textContent).toContain("LPG");
    await user.clear(field("Tank size (litres)"));
    await user.type(field("Tank size (litres)"), "40.5");
    await user.click(screen.getByRole("button", { name: "Save details" }));
    expect(await screen.findByText("Enter whole litres, for example 400.")).toBeTruthy();
    expect(recorded.commands).toEqual([]);

    await user.clear(field("Tank size (litres)"));
    await user.click(fuelType);
    await user.click(await screen.findByRole("option", { name: "Not recorded" }));
    await user.click(screen.getByRole("button", { name: "Save details" }));
    await waitFor(() => expect(recorded.commands).toHaveLength(1));
    expect(recorded.commands[0]?.body.payload).toEqual({ assetId: ASSET_ID, fuelTypeCode: null, tankLitres: null });
  });

  it("sends nothing when nothing changed", async () => {
    const { recorded, user } = await startEditing();
    await user.click(screen.getByRole("button", { name: "Save details" }));
    expect(await screen.findByText("Nothing to save: no changes.")).toBeTruthy();
    expect(recorded.commands).toEqual([]);
    expect(await screen.findByRole("button", { name: "Edit details" })).toBeTruthy();
  });

  it("stops a second editor with the conflict message, and reloads the other person's values", async () => {
    const { recorded, user } = await startEditing({
      role: "ADMIN",
      assetReads: [asset(), asset({ registrationNumber: "LT 999 ZZ", rowVersion: 5 })],
      command: () => ({
        status: 409,
        body: { error: { code: "VERSION_CONFLICT", metadata: { expectedVersion: 4, currentVersion: 5 } } },
      }),
    });
    await user.clear(field("Model"));
    await user.type(field("Model"), "Actros 1845");
    await user.click(screen.getByRole("button", { name: "Save details" }));

    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toContain("Someone else changed this truck. Reload to see their changes.");
    expect(recorded.commands).toHaveLength(1);
    await user.click(within(banner).getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(field("Plate").value).toBe("LT 999 ZZ"));
    expect(field("Model").value).toBe("Actros 2644");
    expect(screen.queryByText(/Someone else changed this truck/)).toBeNull();
  });

  it("keeps what is being typed when the vehicle is read again in the background", async () => {
    const { recorded, user } = await startEditing({
      role: "ADMIN",
      assetReads: [asset(), asset({ registrationNumber: "LT 999 ZZ", rowVersion: 5 })],
    });
    await user.clear(field("Model"));
    await user.type(field("Model"), "Actros 1845");
    await act(async () => {
      await recorded.client.invalidateQueries();
    });
    await waitFor(() => expect(screen.getAllByText("LT 999 ZZ").length).toBeGreaterThan(0));
    expect(field("Model").value).toBe("Actros 1845");
    expect(field("Plate").value).toBe("LT 482 AB");
    await user.click(screen.getByRole("button", { name: "Save details" }));
    await waitFor(() => expect(recorded.commands).toHaveLength(1));
    // Still versioned against what the editor started from.
    expect(recorded.commands[0]?.body.envelope["expectedVersion"]).toBe(4);
  });

  it("names each wrong field in the card's own words and sends nothing", async () => {
    const { recorded, user } = await startEditing();
    await user.clear(field("Year"));
    await user.type(field("Year"), "219");
    await user.type(field("Chassis number"), "99");
    await user.clear(field("Price paid"));
    await user.type(field("Price paid"), "45,000.50");
    await user.clear(field("Axle count"));
    await user.type(field("Axle count"), "three");
    await user.click(screen.getByRole("button", { name: "Save details" }));

    expect(await screen.findByText(`Enter a year between 1950 and ${latestModelYear()}.`)).toBeTruthy();
    expect(screen.getByText("The chassis number is too long (17 characters at most).")).toBeTruthy();
    expect(screen.getByText("Enter the amount in whole francs, without decimals.")).toBeTruthy();
    expect(screen.getByText("Enter a number.")).toBeTruthy();
    expect(screen.getByText("Fix the fields in red, then save again.")).toBeTruthy();
    expect(field("Year").getAttribute("aria-invalid")).toBe("true");
    expect(recorded.commands).toEqual([]);
  });

  it("asks for the date before an amount", async () => {
    const { recorded, user } = await startEditing({
      role: "ADMIN",
      asset: asset({ acquisitionDate: null, acquisitionAmountMinor: null }),
    });
    await user.type(field("Price paid"), "12000000");
    await user.click(screen.getByRole("button", { name: "Save details" }));
    expect(await screen.findByText("Add the date bought to record a price.")).toBeTruthy();
    expect(recorded.commands).toEqual([]);
  });

  it("picks the acquisition date from the calendar, never a future day", async () => {
    const { recorded, user } = await startEditing({
      role: "ADMIN",
      asset: asset({ acquisitionDate: "2024-03-01" }),
    });
    expect(document.querySelector('input[type="date"]')).toBeNull();
    // jsdom restyles every candidate of a role query after each render (~4 ms
    // a button), so the calendar opens once, its controls are found once, and
    // queries stay inside it: page-wide queries after every click timed out on
    // CI (#134).
    const trigger = screen.getByRole("button", { name: "Date bought" });
    const save = screen.getByRole("button", { name: "Save details" });
    await user.click(trigger);
    const calendar = within(await screen.findByRole("dialog"));
    const previousMonth = calendar.getByRole("button", { name: "Previous month" });
    const previousYear = calendar.getByRole("button", { name: "Previous year" });
    const nextYear = calendar.getByRole("button", { name: "Next year" });

    for (let step = 0; step < 4; step += 1) await user.click(nextYear);
    const futureMonth = calendar.getByRole("grid", { name: "March 2028" });
    // Named by the grid; `hidden` skips a second restyle of its 42 days.
    const futureDays = within(futureMonth).getAllByRole("button", { hidden: true });
    expect(futureDays).toHaveLength(42);
    expect(futureDays.every((day) => (day as HTMLButtonElement).disabled)).toBe(true);

    for (let step = 0; step < 4; step += 1) await user.click(previousYear);
    await user.click(previousMonth);
    await user.click(calendar.getByRole("button", { name: "Thursday, 15 February 2024" }));
    expect(trigger.textContent).toContain("15 Feb 2024");
    await user.click(save);
    await waitFor(() => expect(recorded.commands).toHaveLength(1));
    expect(recorded.commands[0]?.body.payload).toEqual({ assetId: ASSET_ID, acquisitionDate: "2024-02-15" });
  });

  // #639: the last day offered is the workspace's today, not the phone's.
  it("offers the workspace's today when the device is still on the day before", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Noon UTC on 30 September: 1 October already at UTC+14, still 30 September on the device.
    vi.setSystemTime(new Date("2026-09-30T12:00:00Z"));
    try {
      const { user } = await startEditing({
        role: "ADMIN",
        timezone: "Pacific/Kiritimati",
        asset: asset({ acquisitionDate: "2026-09-15" }),
      });
      await user.click(screen.getByRole("button", { name: "Date bought" }));
      const calendar = within(await screen.findByRole("dialog"));
      await user.click(calendar.getByRole("button", { name: "Next month" }));
      const day = (name: string) => calendar.getByRole("button", { name, hidden: true }) as HTMLButtonElement;
      expect(day("Thursday, 1 October 2026").disabled).toBe(false);
      expect(day("Friday, 2 October 2026").disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts the server's refusal on the field it is about", async () => {
    const { user } = await startEditing({
      role: "ADMIN",
      command: () => ({ status: 409, body: { error: { code: "DUPLICATE_REGISTRATION_NUMBER" } } }),
    });
    await user.clear(field("Plate"));
    await user.type(field("Plate"), "CE 777 AA");
    await user.click(screen.getByRole("button", { name: "Save details" }));
    expect(await screen.findByText("Another truck already has this plate.")).toBeTruthy();
    expect(field("Plate").getAttribute("aria-invalid")).toBe("true");
  });

  it("saves another field of a vehicle register-asset v1 let in with values the card refuses (#122)", async () => {
    const { recorded, user } = await startEditing({
      role: "ADMIN",
      // v1 took a 60-character chassis number, a model year up to 2100 and an
      // amount without a date; none of them is touched below.
      asset: asset({
        chassisNumber: "WDB9634031L123456-REMORQUE-2009",
        modelYear: 2100,
        acquisitionDate: null,
        acquisitionAmountMinor: 45_000_000,
      }),
    });
    await user.clear(field("Make"));
    await user.type(field("Make"), "MAN");
    await user.click(screen.getByRole("button", { name: "Save details" }));

    await waitFor(() => expect(recorded.commands).toHaveLength(1));
    expect(recorded.commands[0]?.body.payload).toEqual({ assetId: ASSET_ID, manufacturer: "MAN" });
  });

  it("holds a changed chassis number to the rule even where the old one broke it", async () => {
    const { recorded, user } = await startEditing({
      role: "ADMIN",
      asset: asset({ chassisNumber: "WDB9634031L123456-REMORQUE-2009" }),
    });
    await user.type(field("Chassis number"), "X");
    await user.click(screen.getByRole("button", { name: "Save details" }));
    expect(await screen.findByText("The chassis number is too long (17 characters at most).")).toBeTruthy();
    expect(recorded.commands).toEqual([]);
  });

  it("fr-CM: says the chassis and plate rules in Register a vehicle's words", async () => {
    const recorded = await openVehicle(DETAILS, {
      role: "ADMIN",
      locale: "fr-CM",
      command: () => ({ status: 409, body: { error: { code: "DUPLICATE_REGISTRATION_NUMBER" } } }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Modifier les informations" }));
    const chassis = screen.getByRole("textbox", { name: "N° de châssis" });
    await user.type(chassis, "99");
    await user.click(screen.getByRole("button", { name: "Enregistrer les informations" }));
    expect(await screen.findByText("Le numéro de châssis est trop long (17 caractères au plus).")).toBeTruthy();
    expect(recorded.commands).toEqual([]);

    await user.clear(chassis);
    await user.type(chassis, "WDB9634031L123456");
    const plate = screen.getByRole("textbox", { name: "Immatriculation" });
    await user.clear(plate);
    await user.type(plate, "CE 777 AA");
    await user.click(screen.getByRole("button", { name: "Enregistrer les informations" }));
    expect(await screen.findByText("Un autre camion a déjà cette immatriculation.")).toBeTruthy();
  });

  it("shows the amount the same way in the card and in the field", async () => {
    await openVehicle(DETAILS, { role: "ADMIN" });
    const user = userEvent.setup();
    expect(await screen.findByText("1 March 2024 · 45 000 000 FCFA")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Edit details" }));
    const amount = await screen.findByRole("textbox", { name: "Price paid" });
    expect((amount as HTMLInputElement).value).toBe("45 000 000");
    expect(amount.parentElement?.textContent).toContain("FCFA");
    // FCFA follows the amount in English too, as in the card (#712).
    expect(amount.nextElementSibling?.textContent).toBe("FCFA");
  });
});

describe("who may edit", () => {
  it.each(["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as Role[])(
    "%s reads the card without the button",
    async (role) => {
      await openVehicle(DETAILS, { role });
      expect(await screen.findByText("Chassis number")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Edit details" })).toBeNull();
    },
  );

  it("names what is missing once, with no Add for a reader (#306)", async () => {
    await openVehicle(DETAILS, { role: "DRIVER", asset: asset({ registrationNumber: null }) });
    expect((await screen.findByText(/^Not recorded: /)).textContent).toContain("Plate");
    expect(screen.queryByText("Plate")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });

  it("offers an editor one Add for what is missing, which opens the edit (#306)", async () => {
    await openVehicle(DETAILS, { role: "ADMIN", asset: asset({ registrationNumber: null }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add" }));
    expect(field("Plate").value).toBe("");
    expect(await screen.findByRole("button", { name: "Save details" })).toBeTruthy();
  });

  it.each(["DIRECTOR", "ADMIN"] as Role[])("offers %s the button", async (role) => {
    await openVehicle(DETAILS, { role });
    expect(await screen.findByRole("button", { name: "Edit details" })).toBeTruthy();
  });

  it("leaves the acquisition amount out where the books are not kept", async () => {
    await startEditing({ role: "ADMIN", modules: ALL_MODULES.filter((module) => module !== "FINANCE") });
    expect(screen.getByRole("button", { name: "Date bought" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Price paid" })).toBeNull();
  });

  it.each([
    ["en", "SOLD", "This truck is sold; its details can't be changed."],
    ["en", "WRITTEN_OFF", "This truck is written off; its details can't be changed."],
    ["fr-CM", "RETIRED", "Ce camion est retiré du service ; ses informations ne peuvent plus être modifiées."],
  ] as const)("%s: a %s vehicle has no button, and says why", async (locale, status, message) => {
    await openVehicle(DETAILS, { role: "ADMIN", locale, asset: asset({ lifecycleStatus: status }) });
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Edit details|Modifier/ })).toBeNull();
  });

  it("fr-CM: Modifier, Enregistrer les informations and Annuler", async () => {
    await openVehicle(DETAILS, { role: "ADMIN", locale: "fr-CM" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Modifier les informations" }));
    expect(await screen.findByRole("button", { name: "Enregistrer les informations" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Annuler" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Marque" })).toBeTruthy();
    expect(screen.getByText("Se modifie par ses propres actions")).toBeTruthy();
  });

  it("keeps Save and Cancel on the phone", async () => {
    await startEditing({ role: "ADMIN", width: 390 });
    expect(screen.getByRole("button", { name: "Save details" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });
});

describe("History", () => {
  it("shows a details edit as before and after, with the editor's name", async () => {
    await openVehicle(`/assets/${ASSET_ID}/history`, {
      role: "ADMIN",
      history: [
        historyItem({
          eventType: "asset.details_updated",
          kind: "LIFECYCLE",
          actor: { principalId: null, displayName: "Boris", scope: "WORKSPACE" },
          subject: { entityType: "asset", id: ASSET_ID, number: null },
          params: {},
          changes: [
            { field: "registrationNumber", kind: "VALUE", before: "LT 123 AB", after: "LT 132 AB" },
            { field: "fuelTypeCode", kind: "NAME", before: null, after: { fr: "Gasoil", en: "Diesel" } },
            { field: "tankLitres", kind: "VALUE", before: null, after: 400 },
            { field: "acquisitionAmountMinor", kind: "MONEY", before: null, after: 45_000_000 },
            { field: "customValues.axleCount", kind: "VALUE", before: 3, after: 4 },
          ],
        }),
      ],
    });
    const line = await screen.findByTestId("history-story");
    const text = line.textContent?.replace(/\s/g, " ");
    expect(text).toContain("Boris changed the truck's details");
    expect(text).toContain("registration: LT 123 ABbefore: LT 123 AB, LT 132 AB");
    expect(text).toContain("fuel type: Diesel");
    expect(text).toContain("tank size: 400 L");
    expect(text).toContain("acquisition price: 45 000 000 FCFA");
    expect(text).toContain("Axle count: 3before: 3, 4");
    expect([...line.querySelectorAll("del")].map((old) => old.textContent)).toEqual(["LT 123 AB", "3"]);
  });
});

// #91, ADR-0010: the person who regularly drives the vehicle is its assigned
// driver on every surface; "custodian" stays an internal name.
describe("the assigned driver", () => {
  it.each([
    ["en", "Assigned driver", "assigned driver: ", "none"],
    ["fr-CM", "Chauffeur attitré", "chauffeur attitré : ", "aucun"],
  ] as const)("reads as the assigned driver in the header, Details and History (%s)", async (locale, label, field, none) => {
    const named = (name: string | null) => (name === null ? null : { fr: name, en: name });
    const assigned = (before: string | null, after: string | null, eventId: string) =>
      historyItem({
        eventId,
        eventType: "asset.assigned",
        kind: "LIFECYCLE",
        subject: { entityType: "asset", id: ASSET_ID, number: null },
        params: { custodianDisplayName: after, previousCustodianDisplayName: before },
        changes: [{ field: "custodianMembershipId", kind: "NAME", before: named(before), after: named(after) }],
      });
    await openVehicle(DETAILS, {
      role: "ADMIN",
      locale,
      history: [
        assigned("Sali", "Awa", "00000000-0000-4000-8000-0000000000e1"),
        assigned("Awa", null, "00000000-0000-4000-8000-0000000000e2"),
      ],
    });
    expect(await screen.findByText(label, { selector: "dt" })).toBeTruthy();
    expect(document.body.textContent).toContain(`${label} Sali`);
    expect(document.body.textContent).not.toMatch(/custodian|gardien|responsable/i);
    cleanup();
    await closeVehicle();

    await openVehicle(`/assets/${ASSET_ID}/history`, {
      role: "ADMIN",
      locale,
      history: [
        assigned("Sali", "Awa", "00000000-0000-4000-8000-0000000000e1"),
        assigned("Awa", null, "00000000-0000-4000-8000-0000000000e2"),
      ],
    });
    const [changed, removed] = await screen.findAllByTestId("history-story");
    const value = (line: HTMLElement | undefined) => {
      const change = within(line!).getAllByRole("listitem").at(-1);
      return [change?.querySelector("del")?.textContent, change?.lastElementChild?.textContent];
    };
    expect(changed!.textContent).toContain(field.trim());
    expect(value(changed)).toEqual(["Sali", "Awa"]);
    expect(value(removed)).toEqual(["Awa", none]);
    expect(document.body.textContent).not.toMatch(/custodian|gardien|responsable/i);
  });
});
