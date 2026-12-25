import { describe, expect, it } from "vitest";
import { updatePersonCommand } from "./update-person.js";

const personId = "550e8400-e29b-41d4-a716-446655440000";
const command = (payload: Record<string, unknown>) => ({
  name: "update-person",
  version: 1,
  envelope: {
    commandId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
    idempotencyKey: "update-person-001",
    origin: "HUMAN_UI" as const,
    expectedVersion: 1,
  },
  payload: { personId, ...payload },
});

describe("update-person contract", () => {
  it("accepts one changed field, trimmed, and null to clear", () => {
    expect(updatePersonCommand.parse(command({ displayName: " Awa " })).payload.displayName).toBe("Awa");
    expect(updatePersonCommand.parse(command({ phone: null })).payload.phone).toBeNull();
    expect(updatePersonCommand.safeParse(command({ active: false })).success).toBe(true);
  });

  it("carries the linked login's change at its own version, and refuses one that changes nothing", () => {
    const login = { principalId: personId, branchScope: [personId], expectedVersion: 4 };
    expect(updatePersonCommand.parse(command({ branchCode: "YDE", login })).payload.login).toEqual(login);
    for (const refused of [{ principalId: personId, expectedVersion: 4 }, { principalId: personId, role: "CASHIER" }]) {
      expect(updatePersonCommand.safeParse(command({ branchCode: "YDE", login: refused })).success).toBe(false);
    }
  });

  it("refuses a change of nothing, a blank or cleared name, and the login link", () => {
    for (const payload of [{}, { displayName: " " }, { displayName: null }, { membershipId: personId }]) {
      expect(updatePersonCommand.safeParse(command(payload)).success).toBe(false);
    }
  });
});
