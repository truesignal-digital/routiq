import { describe, expect, it } from "vitest";
import { removeMyDashboardCommand } from "./remove-my-dashboard.js";
import { saveMyDashboardCommand } from "./save-my-dashboard.js";

const envelope = {
  commandId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  idempotencyKey: "save-my-dashboard-1",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
  expectedVersion: 0,
};
const dashboardId = "0b7c1a52-3f0e-4c3a-9a51-6f5b1d1c2e3f";
const save = (payload: unknown) =>
  saveMyDashboardCommand.safeParse({ name: "save-my-dashboard", version: 1, envelope, payload });

describe("saveMyDashboardCommand", () => {
  it("accepts a name and rows whose widgets fill their layouts", () => {
    const parsed = save({
      dashboardId,
      name: "  Lundi matin ",
      rows: [
        { layout: "lead", widgets: ["todo", "comingUp"] },
        { layout: "full", widgets: ["vehicles"] },
        { layout: "thirds", widgets: ["months", "branches", "summary"] },
      ],
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.payload.name).toBe("Lundi matin");
  });

  it("refuses a row whose widget count does not match its layout", () => {
    expect(save({ dashboardId, name: "A", rows: [{ layout: "lead", widgets: ["todo"] }] }).success).toBe(false);
    expect(save({ dashboardId, name: "A", rows: [{ layout: "full", widgets: ["todo", "why"] }] }).success).toBe(false);
  });

  it("refuses a widget twice, an unknown widget, no rows or too many", () => {
    expect(
      save({
        dashboardId,
        name: "A",
        rows: [
          { layout: "full", widgets: ["todo"] },
          { layout: "full", widgets: ["todo"] },
        ],
      }).success,
    ).toBe(false);
    expect(save({ dashboardId, name: "A", rows: [{ layout: "full", widgets: ["weather"] }] }).success).toBe(false);
    expect(save({ dashboardId, name: "A", rows: [] }).success).toBe(false);
    expect(
      save({ dashboardId, name: "A", rows: Array.from({ length: 13 }, () => ({ layout: "full", widgets: ["todo"] })) })
        .success,
    ).toBe(false);
  });

  it("refuses a blank or long name, a bad id and any key naming an owner", () => {
    const rows = [{ layout: "full", widgets: ["todo"] }];
    expect(save({ dashboardId, name: "   ", rows }).success).toBe(false);
    expect(save({ dashboardId, name: "x".repeat(41), rows }).success).toBe(false);
    expect(save({ dashboardId: "d1", name: "A", rows }).success).toBe(false);
    expect(save({ dashboardId, name: "A", rows, principalId: dashboardId }).success).toBe(false);
  });
});

describe("removeMyDashboardCommand", () => {
  it("takes the dashboard's id and nothing else", () => {
    const remove = (payload: unknown) =>
      removeMyDashboardCommand.safeParse({ name: "remove-my-dashboard", version: 1, envelope, payload });
    expect(remove({ dashboardId }).success).toBe(true);
    expect(remove({ dashboardId, name: "A" }).success).toBe(false);
  });
});
