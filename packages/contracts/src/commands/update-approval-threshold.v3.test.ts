import { describe, expect, it } from "vitest";
import {
  updateApprovalThresholdV2Payload,
  updateApprovalThresholdV3Payload,
} from "./update-approval-threshold.js";

describe("updateApprovalThresholdV3Payload", () => {
  const money = { recordingThresholdMinor: 100_000, financeCeilingMinor: 1_000_000 };

  it("carries the work-order limit beside the money bands, or leaves it out", () => {
    expect(updateApprovalThresholdV3Payload.parse(money)).toEqual(money);
    const all = { ...money, workOrderThresholdMinor: 0 };
    expect(updateApprovalThresholdV3Payload.parse(all)).toEqual(all);
    expect(updateApprovalThresholdV3Payload.safeParse({ ...money, workOrderThresholdMinor: -1 }).success).toBe(false);
  });

  it("does not change what v2 accepts", () => {
    expect(Object.keys(updateApprovalThresholdV2Payload.shape)).toEqual(Object.keys(money));
  });
});
