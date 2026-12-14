import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  EMPTY_STOCK_BUCKET,
  adjustStock,
  issueStock,
  receiveStock,
  returnStock,
  reverseStockReceipt,
  roundHalfEven,
  type StockBucket,
} from "./stock-valuation.js";

const qty = fc.bigInt({ min: 1n, max: 10_000n });
const cost = fc.bigInt({ min: 0n, max: 100_000_000n });
const receipts = fc.array(fc.tuple(qty, cost), { minLength: 1, maxLength: 8 });

function stocked(lines: [bigint, bigint][]): StockBucket {
  return lines.reduce((b, [q, c]) => receiveStock(b, q, c), EMPTY_STOCK_BUCKET);
}

/** Splits `total` into positive whole steps, using `cuts` as the step sizes until they run out. */
function steps(total: bigint, cuts: bigint[]): bigint[] {
  const out: bigint[] = [];
  let left = total;
  for (const cut of cuts) {
    if (left === 0n) break;
    const step = cut < left ? cut : left;
    out.push(step);
    left -= step;
  }
  if (left > 0n) out.push(left);
  return out;
}

describe("stock valuation on every input", () => {
  it("rounds to the nearest integer, ties to even", () => {
    fc.assert(
      fc.property(fc.bigInt(), fc.bigInt().filter((d) => d !== 0n), (n, d) => {
        const r = roundHalfEven(n, d);
        const error = n - r * d;
        const twice = (error < 0n ? -error : error) * 2n;
        const abs = d < 0n ? -d : d;
        expect(twice <= abs).toBe(true);
        if (twice === abs) expect(r % 2n).toBe(0n);
      }),
    );
  });

  it("draining a bucket in any steps issues exactly its total value and lands on 0/0", () => {
    fc.assert(
      fc.property(receipts, fc.array(qty, { maxLength: 20 }), (lines, cuts) => {
        let b = stocked(lines);
        const total = b.totalValueMinor;
        let issued = 0n;
        for (const step of steps(b.qtyOnHand, cuts)) {
          const issue = issueStock(b, step);
          expect(issue.negativeBalance).toBe(false);
          issued += issue.costMinor;
          b = issue.bucket;
        }
        expect(issued).toBe(total);
        expect(b.qtyOnHand).toBe(0n);
        expect(b.totalValueMinor).toBe(0n);
      }),
    );
  });

  it("returns never exceed the issue's cost, and a full return reconstructs it exactly", () => {
    fc.assert(
      fc.property(qty, cost, fc.array(qty, { maxLength: 20 }), (issueQty, issueCost, cuts) => {
        let returnedQty = 0n;
        let returnedValue = 0n;
        let b = EMPTY_STOCK_BUCKET;
        for (const step of steps(issueQty, cuts)) {
          const ret = returnStock(b, { qty: issueQty, costMinor: issueCost, returnedQty }, step);
          expect(ret.valueMinor >= 0n).toBe(true);
          returnedQty += step;
          returnedValue += ret.valueMinor;
          expect(returnedValue <= issueCost).toBe(true);
          expect(ret.remainingQty).toBe(issueQty - returnedQty);
          b = ret.bucket;
        }
        expect(returnedValue).toBe(issueCost);
        expect(b.totalValueMinor).toBe(issueCost);
        expect(() => returnStock(b, { qty: issueQty, costMinor: issueCost, returnedQty }, 1n)).toThrow(RangeError);
      }),
    );
  });

  it("an overdraw costs available plus shortfall, and flags exactly the issues that go below zero", () => {
    fc.assert(
      fc.property(receipts, qty, (lines, q) => {
        const b = stocked(lines);
        const issue = issueStock(b, q);
        expect(issue.costMinor).toBe(issue.availableCostMinor + issue.shortfallCostMinor);
        expect(issue.availableQty + issue.shortfallQty).toBe(q);
        expect(issue.negativeBalance).toBe(issue.bucket.qtyOnHand < 0n);
        expect(issue.shortfallCostMinor).toBe(b.lastUnitCostMinor * issue.shortfallQty);
      }),
    );
  });

  it("the bucket is always the sum of its movements", () => {
    const op = fc.oneof(
      fc.record({ kind: fc.constant("receive" as const), q: qty, c: cost }),
      fc.record({ kind: fc.constant("issue" as const), q: qty }),
      fc.record({ kind: fc.constant("count" as const), q: fc.bigInt({ min: 0n, max: 10_000n }) }),
    );
    fc.assert(
      fc.property(fc.array(op, { maxLength: 30 }), (ops) => {
        let b = EMPTY_STOCK_BUCKET;
        let qtySum = 0n;
        let valueSum = 0n;
        for (const o of ops) {
          if (o.kind === "receive") {
            b = receiveStock(b, o.q, o.c);
            qtySum += o.q;
            valueSum += o.c;
          } else if (o.kind === "issue") {
            const issue = issueStock(b, o.q);
            b = issue.bucket;
            qtySum -= o.q;
            valueSum -= issue.costMinor;
          } else {
            const adjustment = adjustStock(b, o.q);
            b = adjustment.bucket;
            qtySum += adjustment.deltaQty;
            valueSum += adjustment.valueDeltaMinor;
            expect(b.qtyOnHand).toBe(o.q);
            if (o.q === 0n) expect(b.totalValueMinor).toBe(0n);
          }
          expect(b.qtyOnHand).toBe(qtySum);
          expect(b.totalValueMinor).toBe(valueSum);
          if (b.qtyOnHand > 0n) expect(b.lastUnitCostMinor).toBe(roundHalfEven(b.totalValueMinor, b.qtyOnHand));
        }
      }),
    );
  });

  it("a receipt and its reversal sum to zero, whatever happened between them", () => {
    const between = fc.array(
      fc.oneof(
        fc.record({ kind: fc.constant("receive" as const), q: qty, c: cost }),
        fc.record({ kind: fc.constant("issue" as const), q: qty }),
      ),
      { maxLength: 10 },
    );
    fc.assert(
      fc.property(receipts, qty, cost, between, (before, q, c, ops) => {
        let b = receiveStock(stocked(before), q, c);
        let qtySum = b.qtyOnHand;
        let valueSum = b.totalValueMinor;
        for (const o of ops) {
          if (o.kind === "receive") {
            b = receiveStock(b, o.q, o.c);
            qtySum += o.q;
            valueSum += o.c;
          } else {
            const issue = issueStock(b, o.q);
            b = issue.bucket;
            qtySum -= o.q;
            valueSum -= issue.costMinor;
          }
        }
        const reversal = reverseStockReceipt(b, { qty: q, costMinor: c });
        expect(reversal.deltaQty).toBe(-q);
        expect(reversal.valueDeltaMinor).toBe(-c);
        expect(reversal.bucket.qtyOnHand).toBe(qtySum - q);
        expect(reversal.bucket.totalValueMinor).toBe(valueSum - c);
        expect(reversal.negativeBalance).toBe(reversal.bucket.qtyOnHand < 0n || reversal.bucket.totalValueMinor < 0n);
      }),
    );
  });
});
