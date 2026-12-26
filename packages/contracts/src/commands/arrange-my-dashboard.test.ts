import { describe, expect, it } from "vitest";
import { DASHBOARD_CARDS } from "../dashboards.js";
import { arrangeMyDashboardCommand } from "./arrange-my-dashboard.js";

const accepts = (payload: Record<string, unknown>) =>
  arrangeMyDashboardCommand.safeParse({
    name: "arrange-my-dashboard",
    version: 1,
    envelope: {
      commandId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
      idempotencyKey: "arrange-my-dashboard-001",
      origin: "HUMAN_UI",
      expectedVersion: 0,
    },
    payload,
  }).success;

describe("arrange-my-dashboard contract", () => {
  it("accepts every card once, none at all, and null for the standard dashboard", () => {
    expect(accepts({ cards: DASHBOARD_CARDS.map((card) => ({ card, side: "LEFT" })) })).toBe(true);
    expect(accepts({ cards: [] })).toBe(true);
    expect(accepts({ cards: null })).toBe(true);
  });

  it("refuses a card twice, an unknown card or side, a missing arrangement, and somebody else's id", () => {
    const result = { card: "result", side: "LEFT" };
    for (const payload of [
      { cards: [result, { ...result, side: "RIGHT" }] },
      { cards: [{ card: "weather", side: "LEFT" }] },
      { cards: [{ card: "result", side: "MIDDLE" }] },
      {},
      { cards: null, principalId: "550e8400-e29b-41d4-a716-446655440000" },
    ]) {
      expect(accepts(payload)).toBe(false);
    }
  });
});
