import { describe, expect, it } from "vitest";
import { markNotificationsReadPayload } from "./mark-notifications-read.js";
import { COMMAND_QUEUEABILITY } from "./queueability.js";

const notificationId = "3f6b2a7c-9d41-4a52-8b0e-2c1d5e6f7a8b";

describe("markNotificationsReadPayload", () => {
  it("names a notice and says whether the older ones go with it", () => {
    const payload = { notificationId, andOlder: true };
    expect(markNotificationsReadPayload.parse(payload)).toEqual(payload);
    expect(markNotificationsReadPayload.safeParse({ notificationId }).success).toBe(false);
  });

  it("takes nothing the server derives: the reader comes from the session", () => {
    expect(
      markNotificationsReadPayload.safeParse({ notificationId, andOlder: false, membershipId: notificationId }).success,
    ).toBe(false);
  });

  it("is not queued offline: the bell is a server read", () => {
    expect(COMMAND_QUEUEABILITY["mark-notifications-read"]).toBe(false);
  });
});
