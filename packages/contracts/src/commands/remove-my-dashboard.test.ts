import { describe, expect, it } from "vitest";
import { removeMyDashboardCommand } from "./remove-my-dashboard.js";

const envelope = {
  commandId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  idempotencyKey: "remove-my-dashboard-1",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
  expectedVersion: 1,
};
const dashboardId = "0b7c1a52-3f0e-4c3a-9a51-6f5b1d1c2e3f";

describe("removeMyDashboardCommand", () => {
  it("takes the dashboard's id and nothing else", () => {
    const remove = (payload: unknown) =>
      removeMyDashboardCommand.safeParse({ name: "remove-my-dashboard", version: 1, envelope, payload });
    expect(remove({ dashboardId }).success).toBe(true);
    expect(remove({ dashboardId, name: "A" }).success).toBe(false);
  });
});
