import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assertMoneyMinor, formatXAF } from "./money.js";

/** XAF has exponent 0: one franc is one minor unit, never divided by 100 (AGENTS.md). */
describe("XAF money on every input", () => {
  it("accepts exactly the safe integers", () => {
    fc.assert(
      fc.property(fc.oneof(fc.maxSafeInteger(), fc.double()), (value) => {
        if (Number.isSafeInteger(value)) expect(assertMoneyMinor(value)).toBe(value);
        else expect(() => assertMoneyMinor(value)).toThrow(RangeError);
      }),
    );
  });

  it("shows every franc: the formatted digits are the amount's digits", () => {
    fc.assert(
      fc.property(fc.maxSafeInteger(), fc.constantFrom("fr-CM", "en-CM", "en"), (minor, locale) => {
        const digits = formatXAF(minor, locale).replace(/\D/g, "");
        expect(digits).toBe(String(Math.abs(minor)));
      }),
    );
  });

  it("keeps the sign when asked to", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), (minor) => {
        expect(formatXAF(-minor, { signDisplay: "always" })).toMatch(/[-−]/);
        expect(formatXAF(minor, { signDisplay: "always" })).toContain("+");
      }),
    );
  });
});
