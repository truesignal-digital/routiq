// @vitest-environment jsdom
import type { ActivityDetail } from "@routiq/contracts";
import { screen } from "@testing-library/react";
import { expect, vi } from "vitest";
import { MeCtx, type MeContext } from "../auth/me.js";
import { describeCommandForm } from "../test/form-harness.js";
import { CloseTripForm } from "./CloseTripForm.js";

vi.mock("../assets/useAssets.js", () => ({ useAssets: () => ({ data: undefined }) }));

const TRIP = "00000000-0000-4000-8000-000000000001";
const offsetTime = expect.stringMatching(/T\d{2}:\d{2}:00[+-]\d{2}:\d{2}$/) as string;

const trip = {
  id: TRIP,
  status: "OPEN",
  startedAt: "2026-07-20T06:00:00.000Z",
  endedAt: null,
  rowVersion: 7,
  segments: [
    {
      id: "s1",
      assetId: "00000000-0000-4000-8000-000000000004",
      assetCode: "DLA-T-001",
      role: "PRIMARY",
      endedAt: null,
    },
  ],
  readings: [],
} as unknown as ActivityDetail;

const manager = {
  principalId: "22222222-2222-4222-8222-222222222222",
  role: "ADMIN",
  enabledModules: ["CORE", "ASSETS", "ACTIVITIES"],
  enabledPresets: ["TRUCKING"],
} as unknown as MeContext;

describeCommandForm("CloseTripForm", {
  command: "close-activity",
  render: ({ client, onDismiss }) => (
    <MeCtx.Provider value={manager}>
      <CloseTripForm activity={trip} client={client} onDismiss={onDismiss} />
    </MeCtx.Provider>
  ),
  // From the trip's page the time stays empty: the office often closes days later.
  opened: () => {
    expect((screen.getByLabelText(/^Arrival date and time/) as HTMLInputElement).value).toBe("");
    expect(screen.getByText("Without the km, the distance of this activity is not counted.")).toBeTruthy();
  },
  fill: async (user) => {
    await user.type(screen.getByLabelText(/^Arrival date and time/), "21/07/2026 18:30");
    await user.tab();
  },
  payload: { activityId: TRIP, endedAt: offsetTime },
});
