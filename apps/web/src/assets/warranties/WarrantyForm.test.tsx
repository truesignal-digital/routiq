// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { AssetWarrantyRead } from "@routiq/contracts";
import { FormDialog } from "@/components/command-form.js";
import { sessionStore } from "../../auth/store.js";
import { describeCommandForm } from "../../test/form-harness.js";
import { WarrantyForm } from "./WarrantyForm.js";

const ASSET_ID = "00000000-0000-4000-8000-000000000004";
const WARRANTY_ID = "00000000-0000-4000-8000-0000000a0001";
const SUPPLIER_ID = "00000000-0000-4000-8000-0000000a0011";
const session = { username: "amina", workspaceSlug: "sotrafret" };

const written: AssetWarrantyRead = {
  id: WARRANTY_ID,
  startDate: "2026-01-01",
  endDate: "2027-12-31",
  kmLimit: 100_000,
  supplier: { id: SUPPLIER_ID, name: "Concession Akwa" },
  note: "Engine and gearbox",
  state: "IN_FORCE",
  kmUnknown: false,
  endReason: null,
  supersedesWarrantyId: null,
  supersededByWarrantyId: null,
  createdAt: "2026-01-02T08:00:00.000Z",
  artifacts: [],
};

beforeEach(() => {
  sessionStore.save({ ...session, token: "token", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        items: [
          { id: SUPPLIER_ID, displayName: "Concession Akwa", kind: "GARAGE", phone: null, active: true, rowVersion: 1 },
        ],
        nextCursor: null,
      }),
    ),
  );
});

afterEach(() => {
  sessionStore.logout(session);
  vi.unstubAllGlobals();
});

const limit = () => screen.getByRole<HTMLInputElement>("textbox", { name: /Km limit/ });

describeCommandForm("WarrantyForm", {
  command: "record-warranty",
  render: ({ client, onDismiss }) => (
    <FormDialog onClose={onDismiss}>
      <WarrantyForm pinnedAssetId={ASSET_ID} pinnedAssetLabel="DLA-T-001" client={client} onDismiss={onDismiss} />
    </FormDialog>
  ),
  opened: () => {
    expect(screen.getByText("DLA-T-001")).toBeTruthy();
    expect(limit().value).toBe("");
  },
  fill: async (user: UserEvent) => {
    await user.click(screen.getByRole("combobox", { name: "Supplier" }));
    await user.click(await screen.findByRole("option", { name: /Concession Akwa/ }));
    await user.type(screen.getByLabelText("Warranty starts"), "01/01/2026{Tab}");
    await user.type(screen.getByLabelText("Warranty ends"), "31/12/2027{Tab}");
  },
  payload: {
    warrantyId: expect.any(String),
    assetId: ASSET_ID,
    supplierId: SUPPLIER_ID,
    startDate: "2026-01-01",
    endDate: "2027-12-31",
  },
  refusal: "WARRANTY_NOT_CURRENT",
});

describeCommandForm("WarrantyForm, correcting", {
  command: { command: "record-warranty", intent: "correct" },
  render: ({ client, onDismiss }) => (
    <FormDialog onClose={onDismiss}>
      <WarrantyForm pinnedAssetId={ASSET_ID} corrects={written} client={client} onDismiss={onDismiss} />
    </FormDialog>
  ),
  opened: () => {
    expect(within(screen.getByRole("combobox", { name: "Supplier" })).getByText("Concession Akwa")).toBeTruthy();
    expect(limit().value.replace(/\D/g, "")).toBe("100000");
  },
  empty: async (user) => user.clear(screen.getByLabelText("Warranty ends")),
  fill: async (user) => user.clear(limit()),
  payload: {
    warrantyId: expect.any(String),
    assetId: ASSET_ID,
    supersedesWarrantyId: WARRANTY_ID,
    supplierId: SUPPLIER_ID,
    startDate: "2026-01-01",
    endDate: "2027-12-31",
    note: "Engine and gearbox",
  },
  refusal: "WARRANTY_NOT_CURRENT",
});
