import { describe, expect, it } from "vitest";
import { takeIssueActions, takeIssueCommand } from "./take-issue.js";

const envelope = {
  commandId: "c3d4e5f6-a7b8-49c0-91e2-f3a4b5c6d7e8",
  idempotencyKey: "take-001",
  origin: "HUMAN_UI" as const,
  sourceArtifactIds: [],
};
const issueId = "550e8400-e29b-41d4-a716-446655440000";

function command(payload: Record<string, unknown>) {
  return { name: "take-issue", version: 1, envelope, payload };
}

/** Paths of the fields a parse rejects, so a rejection is proven to come from the field under test. */
function rejectedPaths(input: unknown): string[] {
  const result = takeIssueCommand.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
}

describe("take-issue contract", () => {
  it.each(takeIssueActions)("accepts %s with nothing but the problem, and no version", (action) => {
    expect(takeIssueCommand.parse(command({ issueId, action })).payload).toEqual({ issueId, action });
  });

  it("requires the problem and a known action", () => {
    expect(rejectedPaths(command({ action: "TAKE" }))).toEqual(["payload.issueId"]);
    expect(rejectedPaths(command({ issueId: "not-a-uuid", action: "TAKE" }))).toEqual(["payload.issueId"]);
    expect(rejectedPaths(command({ issueId }))).toEqual(["payload.action"]);
    expect(rejectedPaths(command({ issueId, action: "ASSIGN" }))).toEqual(["payload.action"]);
  });

  it("refuses a person named by the client: whoever taps is on it", () => {
    expect(rejectedPaths(command({ issueId, action: "TAKE", takenBy: issueId }))).toEqual(["payload"]);
  });
});
