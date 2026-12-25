import { describe, expect, it } from "vitest";
import { actor, issueRow, OTHER_ID, workOrderRow } from "../vehicle/test/fixtures.js";
import { problemFacts, repairProgress, workOrderFacts } from "./repair-progress.js";

const herve = actor(OTHER_ID, "Hervé");
const offRoad = (until: string | null) => ({ since: "2026-09-22T08:00:00.000Z", until });
const order = (status: Parameters<typeof workOrderRow>[0], sentBack = false) => ({ id: "w", number: 7, status, sentBack, completedBy: null });
const back = { reason: "Still soft", by: herve, at: "2026-09-25T08:00:00.000Z", artifacts: [], open: true, workOrderId: "w" };

const stands = (facts: Parameters<typeof repairProgress>[0]) => {
  const { current, outcome, steps } = repairProgress(facts);
  return { current, outcome, steps: steps.map((step) => step.key) };
};

describe("where a problem stands", () => {
  it.each([
    ["reported", issueRow()],
    ["taken", issueRow({ takenBy: herve })],
    ["authorization", issueRow({ takenBy: herve, workOrders: [order("SUBMITTED")] })],
    ["repairing", issueRow({ takenBy: herve, workOrders: [order("APPROVED")] })],
    ["signOff", issueRow({ takenBy: herve, workOrders: [order("COMPLETION_SUBMITTED")] })],
    ["repaired", issueRow({ takenBy: herve, status: "RESOLVED", workOrders: [order("COMPLETED")] })],
    ["onTheRoad", issueRow({ takenBy: herve, status: "RESOLVED", offRoad: offRoad("2026-09-24T08:00:00.000Z"), workOrders: [order("COMPLETED")] })],
    ["sentBack", issueRow({ sentBack: back, workOrders: [order("COMPLETED", true)] })],
  ] as const)("%s", (current, issue) => {
    expect(repairProgress(problemFacts(issue)).current).toBe(current);
  });

  it("shows the five steps, and leaves out the road for a vehicle that kept driving", () => {
    expect(stands(problemFacts(issueRow())).steps).toEqual(["reported", "taken", "repairing", "repaired", "onTheRoad"]);
    expect(stands(problemFacts(issueRow({ offRoad: null }))).steps).toEqual(["reported", "taken", "repairing", "repaired"]);
  });

  it("shows the wait for a yes only while it waits, where it waits", () => {
    expect(stands(problemFacts(issueRow({ takenBy: herve, workOrders: [order("SUBMITTED")] }))).steps).toEqual([
      "reported", "taken", "authorization", "repairing", "repaired", "onTheRoad",
    ]);
    expect(stands(problemFacts(issueRow({ takenBy: herve, workOrders: [order("COMPLETION_SUBMITTED")] }))).steps).toEqual([
      "reported", "taken", "repairing", "signOff", "repaired", "onTheRoad",
    ]);
  });

  it("starts over once sent back, then follows whoever takes it", () => {
    const again = issueRow({ sentBack: back, takenBy: herve, workOrders: [order("COMPLETED", true)] });
    expect(stands(problemFacts(again))).toMatchObject({ current: "taken", steps: ["sentBack", "taken", "repairing", "repaired", "onTheRoad"] });
  });

  it("goes back a step, not to the end, when the plan is refused while the problem is open", () => {
    expect(stands(problemFacts(issueRow({ takenBy: herve, workOrders: [order("REJECTED")] })))).toMatchObject({ current: "taken", outcome: null });
  });

  it("draws no repair for one mended on the spot", () => {
    const fixed = issueRow({ status: "RESOLVED", offRoad: null, resolvedAt: "2026-09-23T08:00:00.000Z" });
    expect(stands(problemFacts(fixed))).toEqual({ current: "repaired", outcome: null, steps: ["reported", "repaired"] });
  });

  it("says a dismissed problem ended there", () => {
    expect(stands(problemFacts(issueRow({ status: "DISMISSED" }))).outcome).toBe("dismissed");
  });
});

describe("where a repair stands on its own", () => {
  it("has no report step when nobody reported a problem", () => {
    expect(stands(workOrderFacts(workOrderRow("APPROVED", { issue: null })))).toEqual({
      current: "repairing",
      outcome: null,
      steps: ["taken", "repairing", "repaired"],
    });
  });

  it.each([
    ["REJECTED", "refused"],
    ["CANCELLED", "cancelled"],
  ] as const)("%s ends as %s", (status, outcome) => {
    expect(stands(workOrderFacts(workOrderRow(status))).outcome).toBe(outcome);
  });

  it("agrees with its problem after it was sent back, before and after somebody takes it", () => {
    const { workOrderId: _, ...sentBack } = back;
    const finished = (taken: boolean) => {
      const row = workOrderRow("COMPLETED", { sentBack });
      return repairProgress(workOrderFacts({ ...row, issue: { ...row.issue!, taken } })).current;
    };
    expect(finished(false)).toBe("sentBack");
    expect(finished(true)).toBe("taken");
  });
});
