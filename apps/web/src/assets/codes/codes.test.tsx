// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import jsQR from "jsqr";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetCode } from "@routiq/contracts";
import { ASSET_ID, asset } from "../../vehicle/test/fixtures.js";
import { closeVehicle, openVehicle, printedCode, requested } from "../../vehicle/test/harness.js";

afterEach(async () => {
  cleanup();
  await closeVehicle();
});

/** Reads the drawn code as a phone would, from the shapes on the page. */
function scan(drawing: Element): string | undefined {
  const scale = 4;
  const size = Number(drawing.getAttribute("viewBox")?.split(" ")[2]) * scale;
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  const runs = drawing.querySelector("path")?.getAttribute("d")?.matchAll(/M(\d+) (\d+)h(\d+)v1/g) ?? [];
  for (const [, x, y, width] of runs) {
    for (let py = Number(y) * scale; py < (Number(y) + 1) * scale; py += 1) {
      for (let px = Number(x) * scale; px < (Number(x) + Number(width)) * scale; px += 1) {
        pixels.fill(0, (py * size + px) * 4, (py * size + px) * 4 + 3);
      }
    }
  }
  return jsQR(pixels, size, size)?.data;
}

const sheet = () => document.querySelector<HTMLElement>("[data-print-sheet]");
const labelsOn = (page: Element) => page.querySelectorAll("[data-slot='vehicle-label']").length;

function fleet(count: number): AssetCode[] {
  return Array.from({ length: count }, (_, index) =>
    printedCode({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      assetCode: `VH${index + 1}`,
      registrationNumber: index === 0 ? null : `LT ${index} AB`,
    }),
  );
}

describe("a vehicle's own code", () => {
  const DETAILS = `/assets/${ASSET_ID}/details`;

  it("scans to the address the server gave, with the number to type and the plate under it", async () => {
    await openVehicle(DETAILS, { role: "TECHNICIAN" });
    const drawing = await screen.findByRole("img", { name: "QR code of truck VH003" });
    expect(scan(drawing)).toBe(printedCode(asset()).address);
    const label = within(drawing.closest<HTMLElement>("[data-slot='vehicle-label']")!);
    expect(label.getByText("VH003")).toBeTruthy();
    expect(label.getByText("LT 482 AB")).toBeTruthy();
  });

  it("prints that one label", async () => {
    const { recorded } = await openVehicle(DETAILS, { role: "ADMIN" });
    const print = vi.fn();
    vi.stubGlobal("print", print);
    await userEvent.click(await screen.findByRole("button", { name: "Print this code" }));
    expect(print).toHaveBeenCalledOnce();
    expect(labelsOn(sheet()!)).toBe(1);
    expect(requested(recorded, "/v1/assets/codes").map((url) => url.search)).toEqual([`?assetId=${ASSET_ID}`]);
  });

  it("says why there is no code when the server has no public address, and offers no print", async () => {
    await openVehicle(DETAILS, { role: "ADMIN", codes: null });
    expect(await screen.findByText(/the app’s web address is not set on the server/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Print this code" })).toBeNull();
    expect(sheet()).toBeNull();
  });

  it("offers none for a vehicle that left the fleet", async () => {
    const { recorded } = await openVehicle(DETAILS, { role: "ADMIN", asset: asset({ lifecycleStatus: "SOLD" }) });
    await screen.findByText("Fleet code");
    expect(screen.queryByText("QR code")).toBeNull();
    expect(requested(recorded, "/v1/assets/codes")).toEqual([]);
  });
});

describe("the sheet of codes", () => {
  it("puts five vehicles on one page, each scanning to its own address", async () => {
    const vehicles = fleet(5);
    await openVehicle("/assets/codes", { role: "ADMIN", codes: vehicles });
    expect(await screen.findByText(/^5 codes on 1 A4 sheet\./)).toBeTruthy();
    expect(screen.getAllByRole("img").map(scan)).toEqual(vehicles.map((vehicle) => vehicle.address));
    const pages = sheet()!.querySelectorAll(":scope > div");
    expect([...pages].map(labelsOn)).toEqual([5]);
  });

  it("starts a second page at the thirteenth vehicle", async () => {
    await openVehicle("/assets/codes", { role: "ADMIN", codes: fleet(13) });
    expect(await screen.findByText(/^13 codes on 2 A4 sheets\./)).toBeTruthy();
    expect([...sheet()!.querySelectorAll(":scope > div")].map(labelsOn)).toEqual([12, 1]);
  });

  it("leaves nothing behind for the next page to print", async () => {
    const { router } = await openVehicle("/assets/codes", { role: "ADMIN" });
    await screen.findByRole("button", { name: "Print" });
    expect(sheet()).not.toBeNull();
    await router.navigate({ to: "/assets/$assetId/details", params: { assetId: ASSET_ID } });
    await screen.findByText("Fleet code");
    await waitFor(() => expect(document.querySelectorAll("[data-print-sheet]")).toHaveLength(1));
    await router.navigate({ to: "/assets/$assetId", params: { assetId: ASSET_ID } });
    await waitFor(() => expect(sheet()).toBeNull());
  });

  it("offers no print without a public address or without vehicles", async () => {
    const { client } = await openVehicle("/assets/codes", { role: "ADMIN", codes: null });
    expect(await screen.findByText(/the app’s web address is not set on the server/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Print" })).toBeNull();
    cleanup();
    await closeVehicle(client);

    await openVehicle("/assets/codes", { role: "ADMIN", codes: [] });
    expect(await screen.findByText("No truck has a QR code to print.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Print" })).toBeNull();
  });
});
