// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { ASSET_ID } from "../vehicle/test/fixtures.js";
import { closeVehicle, openVehicle, requested, type VehicleScenario } from "../vehicle/test/harness.js";

afterEach(async () => {
  cleanup();
  await closeVehicle();
});

const VH003 = { id: ASSET_ID, assetCode: "VH003", registrationNumber: "LT 482 AB" };
const TWIN = { id: "00000000-0000-4000-8000-0000000000a2", assetCode: "VH-003", registrationNumber: null };

async function type(typed: string, lookup: VehicleScenario["lookup"]) {
  const opened = await openVehicle("/assets/list", { role: "DRIVER", width: 390, ...(lookup === undefined ? {} : { lookup }) });
  await userEvent.type(await screen.findByLabelText("Open a truck by its code or plate"), `${typed}{Enter}`);
  return opened;
}

describe("opening a vehicle by its number", () => {
  it("opens the one vehicle that has it", async () => {
    const { recorded, router } = await type(" vh003 ", () => [VH003]);
    await screen.findByRole("heading", { level: 1, name: /VH003/ });
    expect(router.state.location.pathname).toBe(`/assets/${ASSET_ID}`);
    expect(requested(recorded, "/v1/assets/lookup").map((url) => url.searchParams.get("number"))).toEqual(["vh003"]);
  });

  it("asks which one when several have it", async () => {
    const { router } = await type("VH 003", () => [TWIN, VH003]);
    await screen.findByText("Several trucks have “VH 003”. Which one do you want to open?");
    expect(router.state.location.pathname).toBe("/assets/list");
    expect(screen.getByRole("link", { name: "VH-003" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "VH003 · LT 482 AB" }).getAttribute("href")).toBe(`/assets/${ASSET_ID}`);
  });

  it("says so when no vehicle has it, and asks again for the same number", async () => {
    let added = false;
    await type("VH003", () => (added ? [VH003] : []));
    await screen.findByText("No truck “VH003” in your branches. Type the whole code or plate.");
    added = true;
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await screen.findByRole("heading", { level: 1, name: /VH003/ });
  });

  it("drops the answer as soon as the number changes", async () => {
    await type("VH00", () => []);
    const field = screen.getByLabelText("Open a truck by its code or plate");
    await screen.findByText(/^No truck “VH00”/);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    await userEvent.type(field, "3");
    expect(screen.queryByText(/^No truck “VH00/)).toBeNull();
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });

  it("does not call a failed search an unknown vehicle", async () => {
    await type("VH003", () => 500);
    expect(await screen.findByText("The search did not work. Check the connection, then try again.")).toBeTruthy();
    expect(screen.queryByText(/^No truck “VH003”/)).toBeNull();
  });
});
