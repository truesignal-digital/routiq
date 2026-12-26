// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { expect } from "vitest";
import type { AssetWarrantyRead } from "@routiq/contracts";
import { FormDialog } from "@/components/command-form.js";
import { describeCommandForm } from "../../test/form-harness.js";
import { EndWarrantyForm } from "./EndWarrantyForm.js";

const ASSET_ID = "00000000-0000-4000-8000-000000000004";
const warranty: AssetWarrantyRead = {
  id: "00000000-0000-4000-8000-0000000a0001",
  startDate: "2026-01-01",
  endDate: "2027-12-31",
  kmLimit: null,
  supplier: { id: "00000000-0000-4000-8000-0000000a0011", name: "Concession Akwa" },
  note: null,
  state: "IN_FORCE",
  kmUnknown: false,
  endReason: null,
  supersedesWarrantyId: null,
  supersededByWarrantyId: null,
  createdAt: "2026-01-02T08:00:00.000Z",
  artifacts: [],
};

describeCommandForm("EndWarrantyForm", {
  command: "end-warranty",
  render: ({ client, onDismiss }) => (
    <FormDialog onClose={onDismiss}>
      <EndWarrantyForm
        warranty={warranty}
        pinnedAssetId={ASSET_ID}
        pinnedAssetLabel="DLA-T-001"
        client={client}
        onDismiss={onDismiss}
      />
    </FormDialog>
  ),
  opened: () => {
    expect(screen.getByText("DLA-T-001")).toBeTruthy();
    expect(screen.getByText(/Concession Akwa/)).toBeTruthy();
  },
  fill: (user) => user.type(screen.getByRole("textbox", { name: "Reason for ending it" }), "Repaired elsewhere"),
  payload: {
    warrantyId: expect.any(String),
    assetId: ASSET_ID,
    endsWarrantyId: warranty.id,
    reason: "Repaired elsewhere",
  },
  refusal: "WARRANTY_NOT_CURRENT",
});
