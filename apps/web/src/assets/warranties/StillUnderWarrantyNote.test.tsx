// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetWarrantyRead, Role } from "@routiq/contracts";
import { MeCtx } from "../../auth/me.js";
import { sessionStore } from "../../auth/store.js";
import { i18n } from "../../i18n/index.js";
import { CreateWorkOrderForm } from "../../maintenance/CreateWorkOrderForm.js";
import { WorkOrderSheet } from "../../maintenance/WorkOrderSheet.js";
import { committed, fakeClient } from "../../test/form-harness.js";
import { ALL_MODULES, ASSET_ID, WORK_ORDER_ID, me, workOrderDetail, workOrderRow } from "../../vehicle/test/fixtures.js";
import { closeVehicle, identity, openVehicle } from "../../vehicle/test/harness.js";

let written = 0;
const warranty = (over: Partial<AssetWarrantyRead> = {}): AssetWarrantyRead => ({
  id: `00000000-0000-4000-8000-0000000a${String((written += 1)).padStart(4, "0")}`,
  startDate: "2026-01-01",
  endDate: "2027-12-31",
  kmLimit: 100_000,
  supplier: { id: "00000000-0000-4000-8000-0000000b0001", name: "Concession Akwa" },
  note: null,
  state: "IN_FORCE",
  kmUnknown: false,
  endReason: null,
  supersedesWarrantyId: null,
  supersededByWarrantyId: null,
  createdAt: "2026-01-02T08:00:00.000Z",
  artifacts: [],
  ...over,
});
const line = (text: RegExp) => (_: string, element: Element | null) =>
  element?.matches("span.block") === true && text.test(element.textContent ?? "");
const COVERED = line(/^Still under warranty until 31 December 2027 or 100\s000\skm, whichever comes first —\sConcession Akwa$/);
const STILL = /Still under warranty/;

const openOrder = async (warranties: AssetWarrantyRead[], role: Role = "TECHNICIAN") => {
  const { recorded } = await openVehicle(`/assets/${ASSET_ID}?panel=work_order:${WORK_ORDER_ID}`, {
    role,
    workOrderDetails: [workOrderDetail("APPROVED")],
    warranties,
  });
  const panel = await screen.findByRole("dialog", { name: workOrderRow("APPROVED").description });
  const asked = () => recorded.requests.filter(({ url }) => url.pathname.endsWith("/warranties")).length;
  return { panel: within(panel), asked };
};

describe("a work order on a vehicle under warranty", () => {
  afterEach(async () => {
    cleanup();
    await closeVehicle();
  });

  it("says so, until when and by whom", async () => {
    const { panel } = await openOrder([warranty()]);
    expect((await panel.findByText(COVERED)).closest("[data-tone]")?.getAttribute("data-tone")).toBe("covered");
    expect(panel.queryByText(/No km reading/)).toBeNull();
  });

  it("names every warranty in force, and says when the km are not known", async () => {
    const { panel } = await openOrder([
      warranty({ kmUnknown: true }),
      warranty({ kmLimit: null, endDate: "2028-06-30", supplier: { id: WORK_ORDER_ID, name: "Carrosserie Bonabéri" } }),
    ]);
    expect(await panel.findByText(COVERED)).toBeTruthy();
    expect(panel.getByText(line(/^Still under warranty until 30 June 2028 —\sCarrosserie Bonabéri$/))).toBeTruthy();
    expect(panel.getAllByText("No km reading yet: only the dates count.")).toHaveLength(1);
  });

  it("says nothing of one that no longer covers it, has not begun or was replaced", async () => {
    const states = ["KM_PASSED", "EXPIRED", "ENDED", "NOT_STARTED", null] as const;
    const { panel, asked } = await openOrder(states.map((state) => warranty({ state })));
    await waitFor(() => expect(asked()).toBeGreaterThan(0));
    await panel.findByText("What happened");
    expect(panel.queryByText(STILL)).toBeNull();
  });

  it("never asks for a cashier, who reads none of a vehicle's papers", async () => {
    const { panel, asked } = await openOrder([warranty()], "CASHIER");
    await panel.findByText("What happened");
    expect(panel.queryByText(STILL)).toBeNull();
    expect(asked()).toBe(0);
  });
});

describe("elsewhere in Maintenance", () => {
  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStore.logout(identity);
    await i18n.changeLanguage("fr-CM");
  });

  const show = async (what: React.ReactNode, answer: () => Response) => {
    await i18n.changeLanguage("en");
    sessionStore.save({ ...identity, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith(`/v1/assets/${ASSET_ID}/warranties`) ? answer() : new Response("{}", { status: 404 }),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MeCtx.Provider value={me("TECHNICIAN", ALL_MODULES)}>{what}</MeCtx.Provider>
      </QueryClientProvider>,
    );
  };
  const covered = () => Response.json({ assetId: ASSET_ID, warranties: [warranty()] });
  const form = (
    <CreateWorkOrderForm
      surface="dialog"
      pinnedAssetId={ASSET_ID}
      pinnedAssetLabel="VH001"
      client={fakeClient(committed())}
      onDismiss={vi.fn()}
    />
  );

  it("says it before the work order is sent", async () => {
    await show(form, covered);
    expect(await screen.findByText(COVERED)).toBeTruthy();
  });

  it("says it on the order opened from the list", async () => {
    await show(
      <WorkOrderSheet
        row={workOrderRow("APPROVED")}
        issues={[]}
        permissions={{ manage: true, approve: false, release: false }}
        money={{ estimate: true, actual: true }}
        onAction={vi.fn()}
      />,
      covered,
    );
    expect(await screen.findByText(COVERED)).toBeTruthy();
  });

  it("owns up when the warranties could not be read, and leaves the form usable", async () => {
    await show(form, () => new Response("{}", { status: 500 }));
    expect(await screen.findByText("Could not load the warranties.")).toBeTruthy();
    expect(screen.getByLabelText("What has to be repaired?")).toBeTruthy();
  });
});
