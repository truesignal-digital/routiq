import { describe, expect, it } from "vitest";
import { wholeShares } from "./shares.js";

describe("wholeShares", () => {
  it.each([
    // Rounded one by one these read 52 + 42 + 5 = 99 and 55 + 34 + 12 = 101.
    [[524, 424, 52], [53, 42, 5]],
    [[548, 337, 115], [55, 34, 11]],
    [[1, 1, 1], [34, 33, 33]],
    [[5], [100]],
  ])("gives %j shares that add up to 100", (parts, shares) => {
    const total = parts.reduce((sum, part) => sum + part, 0);
    expect(wholeShares(parts, total)).toEqual(shares);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBe(100);
  });

  it("only rounds when the parts are not the whole", () => {
    expect(wholeShares([524, 424], 1000)).toEqual([52, 42]);
    expect(wholeShares([1200, -200], 1000)).toEqual([100, 0]);
    expect(wholeShares([10, 20], 0)).toEqual([0, 0]);
    expect(wholeShares([], 0)).toEqual([]);
  });
});
