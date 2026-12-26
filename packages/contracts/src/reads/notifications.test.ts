import { describe, expect, it } from "vitest";
import { NOTIFICATION_FACTS, notificationItem } from "./notifications.js";

const id = "3f6b2a7c-9d41-4a52-8b0e-2c1d5e6f7a8b";

describe("notificationItem", () => {
  it("has one shape for every kind of notice", () => {
    expect(notificationItem.options.map((option) => option.shape.event.value).sort()).toEqual(
      Object.keys(NOTIFICATION_FACTS).sort(),
    );
  });

  it("keeps each kind to its own facts", () => {
    const base = { id, entityId: id, status: "UNREAD", createdAt: "2026-12-25T08:00:00.000Z", actorName: null };
    const facts = { itemName: "Filtre à huile", branchName: "Douala" };
    expect(notificationItem.safeParse({ ...base, event: "COUNT_WAITING", facts }).success).toBe(true);
    expect(notificationItem.safeParse({ ...base, event: "TRANSFER_WAITING", facts }).success).toBe(false);
  });
});
