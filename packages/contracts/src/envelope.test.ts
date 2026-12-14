import { describe, expect, it } from "vitest";
import { commandEnvelope } from "./envelope.js";

const base = { commandId: "6f1c2d3e-4b5a-4c6d-8e7f-901234567890", idempotencyKey: "key-12345678", origin: "OFFLINE_SYNC" };

describe("commandEnvelope", () => {
  it("accepts the device's local time with its offset: offline captures carry Douala time, not UTC", () => {
    expect(commandEnvelope.parse({ ...base, clientOccurredAt: "2026-12-14T06:30:00+01:00" }).clientOccurredAt).toBe("2026-12-14T06:30:00+01:00");
  });

  it("defaults sourceArtifactIds to none", () => {
    expect(commandEnvelope.parse(base).sourceArtifactIds).toEqual([]);
  });

  it("refuses an idempotency key too short to be unique", () => {
    expect(commandEnvelope.safeParse({ ...base, idempotencyKey: "short" }).success).toBe(false);
  });
});
