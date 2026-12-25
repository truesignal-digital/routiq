import { describe, expect, it } from "vitest";
import {
  EMPTY_STOCK_BUCKET,
  adjustStock,
  carriedShare,
  displayedAverageUnitCost,
  issueStock,
  receiveStock,
  returnStock,
  reverseStockReceipt,
  roundHalfEven,
  type StockBucket,
} from "./stock-valuation.js";

/** The rules of #29's resolution, one example each. XAF exponent 0: no division by 100 anywhere. */

function bucket(qtyOnHand: bigint, totalValueMinor: bigint, lastUnitCostMinor: bigint): StockBucket {
  return { qtyOnHand, totalValueMinor, lastUnitCostMinor };
}

describe("roundHalfEven", () => {
  it("divides exactly when it can", () => {
    expect(roundHalfEven(10_000n, 4n)).toBe(2_500n);
    expect(roundHalfEven(0n, 7n)).toBe(0n);
  });

  it("rounds to the nearest", () => {
    expect(roundHalfEven(10_000n, 3n)).toBe(3_333n);
    expect(roundHalfEven(20_000n, 3n)).toBe(6_667n);
    expect(roundHalfEven(-20_000n, 3n)).toBe(-6_667n);
    expect(roundHalfEven(-10_000n, 3n)).toBe(-3_333n);
  });

  it("sends ties to the even neighbour, in both directions and both signs", () => {
    expect(roundHalfEven(5n, 2n)).toBe(2n);
    expect(roundHalfEven(7n, 2n)).toBe(4n);
    expect(roundHalfEven(1n, 2n)).toBe(0n);
    expect(roundHalfEven(3n, 2n)).toBe(2n);
    expect(roundHalfEven(-5n, 2n)).toBe(-2n);
    expect(roundHalfEven(-7n, 2n)).toBe(-4n);
    expect(roundHalfEven(5n, -2n)).toBe(-2n);
    expect(roundHalfEven(-7n, -2n)).toBe(4n);
    expect(roundHalfEven(6_667n, 2n)).toBe(3_334n);
  });

  it("refuses a zero denominator", () => {
    expect(() => roundHalfEven(1n, 0n)).toThrow(new RangeError("cannot divide by zero"));
  });
});

describe("receiveStock", () => {
  it("adds quantity and exact cost, and snapshots the average", () => {
    expect(receiveStock(EMPTY_STOCK_BUCKET, 3n, 10_000n)).toEqual(bucket(3n, 10_000n, 3_333n));
  });

  it("accepts a free receipt", () => {
    expect(receiveStock(bucket(2n, 1_000n, 500n), 2n, 0n)).toEqual(bucket(4n, 1_000n, 250n));
  });

  it("heals a negative bucket in quantity and value", () => {
    expect(receiveStock(bucket(-3n, -10_500n, 3_500n), 5n, 17_500n)).toEqual(bucket(2n, 7_000n, 3_500n));
  });

  it("keeps the last unit cost when the receipt leaves the bucket at or below zero", () => {
    expect(receiveStock(bucket(-3n, -9_000n, 3_000n), 3n, 12_000n)).toEqual(bucket(0n, 3_000n, 3_000n));
    expect(receiveStock(bucket(-5n, -9_000n, 3_000n), 3n, 12_000n)).toEqual(bucket(-2n, 3_000n, 3_000n));
  });

  it("refuses a quantity that is not positive and a negative cost", () => {
    expect(() => receiveStock(EMPTY_STOCK_BUCKET, 0n, 1n)).toThrow(
      new RangeError("received quantity must be a positive whole number, got 0"),
    );
    expect(() => receiveStock(EMPTY_STOCK_BUCKET, -1n, 1n)).toThrow(RangeError);
    expect(() => receiveStock(EMPTY_STOCK_BUCKET, 1n, -1n)).toThrow(
      new RangeError("receipt cost must not be negative, got -1"),
    );
  });
});

describe("issueStock", () => {
  const filters = receiveStock(EMPTY_STOCK_BUCKET, 3n, 10_000n);

  it("issues 3 filters bought for 10 000 XAF one by one for exactly 10 000", () => {
    const first = issueStock(filters, 1n);
    expect(first.costMinor).toBe(3_333n);
    expect(first.bucket).toEqual(bucket(2n, 6_667n, 3_334n));
    const second = issueStock(first.bucket, 1n);
    expect(second.costMinor).toBe(3_334n);
    expect(second.bucket).toEqual(bucket(1n, 3_333n, 3_333n));
    const third = issueStock(second.bucket, 1n);
    expect(third.costMinor).toBe(3_333n);
    expect(third.bucket).toEqual(bucket(0n, 0n, 3_333n));
    expect(first.costMinor + second.costMinor + third.costMinor).toBe(10_000n);
  });

  it("lands a full issue on exactly 0/0", () => {
    expect(issueStock(filters, 3n)).toEqual({
      costMinor: 10_000n,
      availableQty: 3n,
      availableCostMinor: 10_000n,
      shortfallQty: 0n,
      shortfallCostMinor: 0n,
      negativeBalance: false,
      bucket: bucket(0n, 0n, 3_333n),
    });
  });

  it("splits an overdraw: the available part takes all value, the shortfall is priced at the last unit cost", () => {
    const stocked = receiveStock(EMPTY_STOCK_BUCKET, 2n, 7_000n);
    expect(issueStock(stocked, 5n)).toEqual({
      costMinor: 17_500n,
      availableQty: 2n,
      availableCostMinor: 7_000n,
      shortfallQty: 3n,
      shortfallCostMinor: 10_500n,
      negativeBalance: true,
      bucket: bucket(-3n, -10_500n, 3_500n),
    });
  });

  it("takes the remaining value even when it differs from the last unit cost", () => {
    const issue = issueStock(bucket(2n, 7_001n, 3_000n), 3n);
    expect(issue.availableCostMinor).toBe(7_001n);
    expect(issue.shortfallCostMinor).toBe(3_000n);
    expect(issue.bucket).toEqual(bucket(-1n, -3_000n, 3_000n));
  });

  it("prices a never-stocked article's shortfall at 0 and flags it", () => {
    expect(issueStock(EMPTY_STOCK_BUCKET, 4n)).toEqual({
      costMinor: 0n,
      availableQty: 0n,
      availableCostMinor: 0n,
      shortfallQty: 4n,
      shortfallCostMinor: 0n,
      negativeBalance: true,
      bucket: bucket(-4n, 0n, 0n),
    });
  });

  it("draws nothing from a bucket at zero or below, whatever value it carries", () => {
    const fromZero = issueStock(bucket(0n, 500n, 1_000n), 1n);
    expect(fromZero.availableQty).toBe(0n);
    expect(fromZero.availableCostMinor).toBe(0n);
    expect(fromZero.costMinor).toBe(1_000n);
    expect(fromZero.bucket).toEqual(bucket(-1n, -500n, 1_000n));
    const fromNegative = issueStock(bucket(-2n, -2_000n, 1_000n), 1n);
    expect(fromNegative.shortfallQty).toBe(1n);
    expect(fromNegative.bucket).toEqual(bucket(-3n, -3_000n, 1_000n));
  });

  it("refuses a quantity that is not positive", () => {
    expect(() => issueStock(filters, 0n)).toThrow(
      new RangeError("issued quantity must be a positive whole number, got 0"),
    );
  });
});

describe("returnStock", () => {
  const issued = { qty: 3n, costMinor: 10_000n, returnedQty: 0n };

  it("reconstructs the issue cost exactly across partial returns", () => {
    const first = returnStock(EMPTY_STOCK_BUCKET, issued, 1n);
    expect(first).toEqual({ valueMinor: 3_333n, remainingQty: 2n, bucket: bucket(1n, 3_333n, 3_333n) });
    const second = returnStock(first.bucket, { ...issued, returnedQty: 1n }, 1n);
    expect(second).toEqual({ valueMinor: 3_334n, remainingQty: 1n, bucket: bucket(2n, 6_667n, 3_334n) });
    const third = returnStock(second.bucket, { ...issued, returnedQty: 2n }, 1n);
    expect(third).toEqual({ valueMinor: 3_333n, remainingQty: 0n, bucket: bucket(3n, 10_000n, 3_333n) });
  });

  it("returns the rest at once for exactly what is left of the cost", () => {
    expect(returnStock(EMPTY_STOCK_BUCKET, { ...issued, returnedQty: 1n }, 2n).valueMinor).toBe(6_667n);
  });

  it("caps a return at the issue's net remaining quantity", () => {
    expect(() => returnStock(EMPTY_STOCK_BUCKET, { ...issued, returnedQty: 2n }, 2n)).toThrow(
      new RangeError("cannot return 2: only 1 of the issue remain"),
    );
    expect(() => returnStock(EMPTY_STOCK_BUCKET, issued, 4n)).toThrow(RangeError);
  });

  it("refuses quantities that make no sense", () => {
    expect(() => returnStock(EMPTY_STOCK_BUCKET, issued, 0n)).toThrow(
      new RangeError("returned quantity must be a positive whole number, got 0"),
    );
    expect(() => returnStock(EMPTY_STOCK_BUCKET, { ...issued, qty: 0n }, 1n)).toThrow(
      new RangeError("issued quantity must be a positive whole number, got 0"),
    );
    expect(() => returnStock(EMPTY_STOCK_BUCKET, { ...issued, returnedQty: -1n }, 1n)).toThrow(
      new RangeError("already returned quantity must not be negative, got -1"),
    );
  });
});

describe("adjustStock", () => {
  it("values found stock and shrinkage at the current average", () => {
    expect(adjustStock(bucket(3n, 10_000n, 3_333n), 4n)).toEqual({
      deltaQty: 1n,
      valueDeltaMinor: 3_333n,
      bucket: bucket(4n, 13_333n, 3_333n),
    });
    expect(adjustStock(bucket(3n, 10_000n, 3_333n), 1n)).toEqual({
      deltaQty: -2n,
      valueDeltaMinor: -6_667n,
      bucket: bucket(1n, 3_333n, 3_333n),
    });
  });

  it("changes nothing when the count matches", () => {
    expect(adjustStock(bucket(3n, 10_000n, 3_333n), 3n)).toEqual({
      deltaQty: 0n,
      valueDeltaMinor: 0n,
      bucket: bucket(3n, 10_000n, 3_333n),
    });
  });

  it("sets the value to exactly 0 on a recount to zero, posting the residual out", () => {
    expect(adjustStock(bucket(3n, 10_000n, 3_333n), 0n)).toEqual({
      deltaQty: -3n,
      valueDeltaMinor: -10_000n,
      bucket: bucket(0n, 0n, 3_333n),
    });
    expect(adjustStock(bucket(0n, 500n, 1_000n), 0n)).toEqual({
      deltaQty: 0n,
      valueDeltaMinor: -500n,
      bucket: bucket(0n, 0n, 1_000n),
    });
    expect(adjustStock(bucket(-2n, -7_000n, 3_500n), 0n).bucket).toEqual(bucket(0n, 0n, 3_500n));
  });

  it("heals a negative bucket at the last unit cost", () => {
    expect(adjustStock(bucket(-3n, -10_500n, 3_500n), 2n)).toEqual({
      deltaQty: 5n,
      valueDeltaMinor: 17_500n,
      bucket: bucket(2n, 7_000n, 3_500n),
    });
  });

  it("values found stock on an empty bucket at the last unit cost, else 0", () => {
    expect(adjustStock(bucket(0n, 0n, 1_200n), 2n).valueDeltaMinor).toBe(2_400n);
    expect(adjustStock(EMPTY_STOCK_BUCKET, 2n)).toEqual({
      deltaQty: 2n,
      valueDeltaMinor: 0n,
      bucket: bucket(2n, 0n, 0n),
    });
  });

  it("refuses a negative count", () => {
    expect(() => adjustStock(EMPTY_STOCK_BUCKET, -1n)).toThrow(
      new RangeError("counted quantity must not be negative, got -1"),
    );
  });
});

describe("reverseStockReceipt", () => {
  it("takes the receipt's own quantity and cost back out, not the average", () => {
    // 10 at 1 000, then 10 at 5 000: the average is 3 000, the second receipt
    // still leaves with its own 50 000.
    const held = receiveStock(receiveStock(EMPTY_STOCK_BUCKET, 10n, 10_000n), 10n, 50_000n);
    expect(reverseStockReceipt(held, { qty: 10n, costMinor: 50_000n })).toEqual({
      deltaQty: -10n,
      valueDeltaMinor: -50_000n,
      negativeBalance: false,
      bucket: bucket(10n, 10_000n, 1_000n),
    });
  });

  it("lands the only receipt on exactly 0/0 and keeps the last unit cost", () => {
    const held = receiveStock(EMPTY_STOCK_BUCKET, 10n, 50_000n);
    expect(reverseStockReceipt(held, { qty: 10n, costMinor: 50_000n })).toEqual({
      deltaQty: -10n,
      valueDeltaMinor: -50_000n,
      negativeBalance: false,
      bucket: bucket(0n, 0n, 5_000n),
    });
  });

  it("flags a balance taken below zero by parts already issued", () => {
    const issued = issueStock(receiveStock(EMPTY_STOCK_BUCKET, 10n, 50_000n), 4n).bucket;
    expect(reverseStockReceipt(issued, { qty: 10n, costMinor: 50_000n })).toEqual({
      deltaQty: -10n,
      valueDeltaMinor: -50_000n,
      negativeBalance: true,
      bucket: bucket(-4n, -20_000n, 5_000n),
    });
  });

  it("flags a value taken below zero while the quantity stays positive", () => {
    // 10 at 1 000 and 10 at 5 000, 5 issued at the 3 000 average: reversing the
    // dearer receipt leaves 5 parts worth -5 000.
    const held = receiveStock(receiveStock(EMPTY_STOCK_BUCKET, 10n, 10_000n), 10n, 50_000n);
    const issued = issueStock(held, 5n).bucket;
    const reversal = reverseStockReceipt(issued, { qty: 10n, costMinor: 50_000n });
    expect(reversal.negativeBalance).toBe(true);
    expect(reversal.bucket).toEqual(bucket(5n, -5_000n, -1_000n));
  });

  it("does not flag a bucket left at exactly zero", () => {
    const zeroQty = reverseStockReceipt(bucket(10n, 60_000n, 6_000n), { qty: 10n, costMinor: 50_000n });
    expect(zeroQty.negativeBalance).toBe(false);
    expect(zeroQty.bucket).toEqual(bucket(0n, 10_000n, 6_000n));
    const zeroValue = reverseStockReceipt(bucket(12n, 50_000n, 4_167n), { qty: 10n, costMinor: 50_000n });
    expect(zeroValue.negativeBalance).toBe(false);
    expect(zeroValue.bucket).toEqual(bucket(2n, 0n, 0n));
  });

  it("reverses a free receipt", () => {
    expect(reverseStockReceipt(bucket(3n, 900n, 300n), { qty: 1n, costMinor: 0n })).toEqual({
      deltaQty: -1n,
      valueDeltaMinor: 0n,
      negativeBalance: false,
      bucket: bucket(2n, 900n, 450n),
    });
  });

  it("refuses a receipt that is not positive in quantity or is negative in cost", () => {
    expect(() => reverseStockReceipt(EMPTY_STOCK_BUCKET, { qty: 0n, costMinor: 1n })).toThrow(
      new RangeError("received quantity must be a positive whole number, got 0"),
    );
    expect(() => reverseStockReceipt(EMPTY_STOCK_BUCKET, { qty: -2n, costMinor: 1n })).toThrow(RangeError);
    expect(() => reverseStockReceipt(EMPTY_STOCK_BUCKET, { qty: 1n, costMinor: -1n })).toThrow(
      new RangeError("receipt cost must not be negative, got -1"),
    );
  });
});

describe("displayedAverageUnitCost", () => {
  it("shows 5 000 for 6 filters worth 30 000", () => {
    expect(displayedAverageUnitCost(6n, 30_000n)).toBe(5_000n);
  });

  it("rounds a non-integer average half-even, for display only", () => {
    // 3 parts worth 10 000: 3 333.33 shows 3 333; 2 worth 5 001: 2 500.5 shows 2 500.
    expect(displayedAverageUnitCost(3n, 10_000n)).toBe(3_333n);
    expect(displayedAverageUnitCost(2n, 5_001n)).toBe(2_500n);
  });

  it("has no average when nothing is on hand", () => {
    expect(displayedAverageUnitCost(0n, 0n)).toBeNull();
  });

  it("has none for a balance below zero either", () => {
    expect(displayedAverageUnitCost(-2n, -10_000n)).toBeNull();
  });
});

describe("carriedShare", () => {
  it("gives the last units the remainder, so the parts sum to the carried value", () => {
    const carried = { qty: 3n, valueMinor: 100n };
    const parts = [0n, 1n, 2n].map((accountedQty) => carriedShare({ ...carried, accountedQty }, 1n));
    expect(parts).toEqual([33n, 34n, 33n]);
    expect(carriedShare({ ...carried, accountedQty: 0n }, 3n)).toBe(100n);
  });

  it("refuses more than is in transit, and nothing at all", () => {
    expect(() => carriedShare({ qty: 3n, valueMinor: 100n, accountedQty: 2n }, 2n)).toThrow("only 1 are in transit");
    expect(() => carriedShare({ qty: 3n, valueMinor: 100n, accountedQty: 0n }, 0n)).toThrow(
      new RangeError("moved quantity must be a positive whole number, got 0"),
    );
  });

  it("refuses units that never left, and a negative number already accounted for", () => {
    expect(() => carriedShare({ qty: 0n, valueMinor: 100n, accountedQty: 0n }, 1n)).toThrow(
      new RangeError("carried quantity must be a positive whole number, got 0"),
    );
    expect(() => carriedShare({ qty: 3n, valueMinor: 100n, accountedQty: -1n }, 1n)).toThrow(
      new RangeError("accounted quantity must not be negative, got -1"),
    );
  });
});
