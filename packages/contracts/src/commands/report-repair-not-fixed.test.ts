import { describe, expect, it } from "vitest";
import { reportRepairNotFixedCommand } from "./report-repair-not-fixed.js";

const envelope = {
  commandId: "c3d4e5f6-a7b8-49c0-91e2-f3a4b5c6d7e8",
  idempotencyKey: "not-fixed-001",
  origin: "HUMAN_UI" as const,
  sourceArtifactIds: [] as string[],
};
const workOrderId = "550e8400-e29b-41d4-a716-446655440000";
const newIssueId = "550e8400-e29b-41d4-a716-446655440001";
const photoId = "550e8400-e29b-41d4-a716-446655440002";
const said = { workOrderId, newIssueId, reason: "Les freins grincent encore" };

function command(payload: Record<string, unknown>, sourceArtifactIds: string[] = []) {
  return { name: "report-repair-not-fixed", version: 1, envelope: { ...envelope, sourceArtifactIds }, payload };
}

/** Paths of the fields a parse rejects, so a rejection is proven to come from the field under test. */
function rejectedPaths(input: unknown): string[] {
  const result = reportRepairNotFixedCommand.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
}

describe("report-repair-not-fixed contract", () => {
  it("accepts a reason alone, trimmed: no photo and no severity asked for", () => {
    expect(
      reportRepairNotFixedCommand.parse(command({ ...said, reason: "  Les freins grincent encore " })).payload,
    ).toEqual(said);
  });

  it("carries photos in the envelope and either answer to whether it can be driven", () => {
    expect(reportRepairNotFixedCommand.parse(command(said, [photoId])).envelope.sourceArtifactIds).toEqual([photoId]);
    for (const safetyCritical of [true, false]) {
      expect(reportRepairNotFixedCommand.parse(command({ ...said, safetyCritical })).payload.safetyCritical).toBe(
        safetyCritical,
      );
    }
  });

  it("refuses a blank or oversized reason", () => {
    expect(rejectedPaths(command({ ...said, reason: "   " }))).toEqual(["payload.reason"]);
    expect(rejectedPaths(command({ ...said, reason: "x".repeat(501) }))).toEqual(["payload.reason"]);
  });

  it("requires the repair and the id of a problem it may have to create", () => {
    expect(rejectedPaths(command({ newIssueId, reason: said.reason }))).toEqual(["payload.workOrderId"]);
    expect(rejectedPaths(command({ workOrderId, reason: said.reason }))).toEqual(["payload.newIssueId"]);
  });

  it("refuses fields it does not know, such as a cost or a reporter", () => {
    expect(rejectedPaths(command({ ...said, actualCostMinor: "0" }))).toEqual(["payload"]);
    expect(rejectedPaths(command({ ...said, reportedBy: workOrderId }))).toEqual(["payload"]);
  });
});
