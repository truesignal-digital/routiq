import { describe, expect, it } from "vitest";
import { readingDate } from "./readingDate.js";

describe("readingDate", () => {
  it("gives the hour of a reading someone took", () => {
    expect(readingDate({ observedAt: "2026-11-30T09:10:00.000Z", observedOn: null }, "fr")).toMatch(/30 nov.*\d{2}:\d{2}/);
  });

  it("gives the day alone when the customer's file had no hour", () => {
    // Midnight in Douala is still the day before in UTC: the day comes from the server.
    expect(readingDate({ observedAt: "2026-11-29T23:00:00.000Z", observedOn: "2026-11-30" }, "fr")).toBe("30 novembre 2026");
  });
});
