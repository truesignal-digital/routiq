import { describe, expect, it } from "vitest";
import { z } from "zod";
import { cursorCodec, isIsoDate, isIsoTimestamp } from "./cursor.js";

/** A cursor is client-held: boundaries the server never mints are refused at decode, before Postgres (#796, N4). */
describe("cursor boundaries", () => {
  it("accepts timestamps and dates only in years 1 to 9999", () => {
    expect(isIsoTimestamp("2026-03-01T10:00:00.000Z")).toBe(true);
    expect(isIsoTimestamp("0001-01-01T00:00:00.000Z")).toBe(true);
    expect(isIsoTimestamp("0000-12-31T23:59:59.000Z")).toBe(false);
    expect(isIsoDate("9999-12-31")).toBe(true);
    expect(isIsoDate("0000-06-01")).toBe(false);
  });

  it("refuses a decoded cursor holding a string Postgres cannot store", () => {
    const codec = cursorCodec(z.object({ value: z.string() }));
    expect(codec.decode(codec.encode({ value: "plain" }))).toEqual({ value: "plain" });
    expect(codec.decode(codec.encode({ value: "a\u0000b" }))).toBeUndefined();
    expect(codec.decode(codec.encode({ value: "\ud800" }))).toBeUndefined();
  });
});
