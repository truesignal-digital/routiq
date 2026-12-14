import fc from "fast-check";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "./canonical-json.js";

/**
 * Keys a client could send. Plain ASCII alone misses the keys collation treats
 * as equal, so half come from a small alphabet of look-alikes: case pairs,
 * a precomposed and a combining accent, zero-width and control characters.
 */
const key = fc.oneof(
  fc.string({ unit: fc.constantFrom("a", "A", "e", "\u00e9", "\u0301", "\u200b", "\u0000", "_", "-"), maxLength: 3 }),
  fc.string({ unit: "binary", maxLength: 6 }),
);
const leaf = fc.oneof(fc.string(), fc.integer(), fc.double({ noNaN: true, noDefaultInfinity: true }).filter((n) => !Object.is(n, -0)), fc.boolean(), fc.constant(null));

/** Any JSON value a client could send, nested a few levels. */
const { payload } = fc.letrec<{ payload: unknown }>((tie) => ({
  payload: fc.oneof({ depthSize: "small" }, leaf, fc.array(tie("payload"), { maxLength: 3 }), fc.dictionary(key, tie("payload"), { maxKeys: 6 })),
}));

/** The same object with its keys in another order, at every depth. */
function shuffled(value: unknown, seed: number): unknown {
  if (Array.isArray(value)) return value.map((item, index) => shuffled(item, seed + index));
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    // A seeded Fisher-Yates so a failure reproduces from fast-check's seed.
    let state = seed >>> 0;
    for (let index = entries.length - 1; index > 0; index -= 1) {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
      const other = state % (index + 1);
      [entries[index], entries[other]] = [entries[other] as [string, unknown], entries[index] as [string, unknown]];
    }
    return Object.fromEntries(entries.map(([key, item]) => [key, shuffled(item, seed + key.length)]));
  }
  return value;
}

const asWire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("canonicalJson (idempotency comparison)", () => {
  it("gives one text for a payload whatever order its keys arrive in", () => {
    fc.assert(fc.property(payload, fc.integer(), (value, seed) => canonicalJson(shuffled(value, seed)) === canonicalJson(value)));
  });

  it("keeps keys that localeCompare calls equal in a fixed order", () => {
    // Found by the property above: "a" and "a​" compare equal under
    // localeCompare, so the arrival order leaked into the fingerprint.
    expect(canonicalJson({ a: 1, "a​": 2 })).toBe(canonicalJson({ "a​": 2, a: 1 }));
    expect(canonicalJson({ "é": 1, "é": 2 })).toBe(canonicalJson({ "é": 2, "é": 1 }));
  });

  it("orders keys that collation calls equal the same way from any arrival order", () => {
    // Every key here compares equal to "a" under localeCompare.
    const ties = ["a", "a\u200b", "a\u0000", "\u0000a", "a\u200b\u200b", "\u200ba"];
    fc.assert(
      fc.property(fc.shuffledSubarray(ties, { minLength: 2 }), fc.integer(), (keys, seed) => {
        const value = Object.fromEntries(keys.map((name, index) => [name, index]));
        return canonicalJson(shuffled(value, seed)) === canonicalJson(value);
      }),
    );
  });

  it("breaks collation ties by code unit, so the tie order is fixed too", () => {
    expect(canonicalJson({ "a\u200b": 1, a: 2 })).toBe(`{"a":2,"a\u200b":1}`);
  });

  it("keeps the key order every stored fingerprint was made with", () => {
    // Golden: receipts already in the database were fingerprinted with keys in
    // localeCompare order ("a" before "B"), not code-unit order ("B" before "a").
    // Changing it would turn retries of those commands into IDEMPOTENCY_KEY_REUSED.
    expect(canonicalJson({ B: 1, a: 2, _c: 3, "10": 4, "9": 5, amountMinor: 6, assetId: 7 })).toBe(
      '{"9":5,"10":4,"_c":3,"a":2,"amountMinor":6,"assetId":7,"B":1}',
    );
  });

  it("never lets two different payloads share a text", () => {
    fc.assert(
      // Compared as wire JSON: a payload has no prototype, and the generator can make null-prototype objects.
      fc.property(payload, payload, (left, right) => canonicalJson(left) !== canonicalJson(right) || isDeepStrictEqual(asWire(left), asWire(right))),
    );
    // Equal texts from generated pairs are rare, so also check payloads that differ by one leaf.
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.jsonValue({ maxDepth: 1 }), { minKeys: 1 }), fc.jsonValue({ maxDepth: 1 }), (value, leaf) => {
        const key = Object.keys(value)[0] as string;
        fc.pre(!isDeepStrictEqual(value[key], leaf));
        return canonicalJson(value) !== canonicalJson({ ...value, [key]: leaf });
      }),
    );
  });

  it("round-trips: the canonical text parses back to the same payload", () => {
    fc.assert(fc.property(payload, (value) => canonicalJson(JSON.parse(canonicalJson(value))) === canonicalJson(value)));
  });

  it("ignores members that are undefined, as JSON on the wire would", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.jsonValue({ maxDepth: 1 })), fc.string(), (value, extra) => {
        fc.pre(!(extra in value));
        return canonicalJson({ ...value, [extra]: undefined }) === canonicalJson(value);
      }),
    );
  });
});
