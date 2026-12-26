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
  return lines.reduce((b, [q, c]) => receiveStock(b, q, c).bucket, EMPTY_STOCK_BUCKET);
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

  /** One store's history: receipts, issues, returns, counts, and receipts taken back. */
  const history = fc.array(
    fc.oneof(
      fc.record({ kind: fc.constant("receive" as const), q: qty, c: cost }),
      fc.record({ kind: fc.constant("issue" as const), q: qty }),
      fc.record({ kind: fc.constant("return" as const), q: qty, pick: fc.nat() }),
      fc.record({ kind: fc.constant("count" as const), q: fc.bigInt({ min: 0n, max: 10_000n }) }),
      fc.record({ kind: fc.constant("reverse" as const), pick: fc.nat() }),
    ),
    { maxLength: 30 },
  );

  it("the bucket is the sum of its movements and corrections, and units on hand are never worth less than 0", () => {
    fc.assert(
      fc.property(history, (ops) => {
        let b = EMPTY_STOCK_BUCKET;
        let qtySum = 0n;
        let valueSum = 0n;
        const receipts: { qty: bigint; costMinor: bigint }[] = [];
        const issues: { qty: bigint; costMinor: bigint; returnedQty: bigint }[] = [];
        for (const o of ops) {
          if (o.kind === "receive") {
            const received = receiveStock(b, o.q, o.c);
            b = received.bucket;
            qtySum += o.q;
            valueSum += o.c + received.correctionMinor;
            receipts.push({ qty: o.q, costMinor: o.c });
          } else if (o.kind === "issue") {
            const issue = issueStock(b, o.q);
            expect(issue.costMinor >= 0n).toBe(true);
            // A sound store needs no correction before parts leave it.
            expect(issue.correctionMinor).toBe(0n);
            b = issue.bucket;
            qtySum -= o.q;
            valueSum -= issue.costMinor;
            issues.push({ qty: o.q, costMinor: issue.costMinor, returnedQty: 0n });
          } else if (o.kind === "return") {
            const issued = issues[o.pick % Math.max(issues.length, 1)];
            if (issued === undefined || issued.returnedQty === issued.qty) continue;
            const left = issued.qty - issued.returnedQty;
            const back = o.q < left ? o.q : left;
            const returned = returnStock(b, issued, back);
            expect(returned.valueMinor >= 0n).toBe(true);
            b = returned.bucket;
            issued.returnedQty += back;
            qtySum += back;
            valueSum += returned.valueMinor + returned.correctionMinor;
          } else if (o.kind === "reverse") {
            const [receipt] = receipts.splice(o.pick % Math.max(receipts.length, 1), 1);
            if (receipt === undefined) continue;
            const reversal = reverseStockReceipt(b, receipt);
            expect(reversal.deltaQty).toBe(-receipt.qty);
            expect(reversal.valueDeltaMinor).toBe(-receipt.costMinor);
            expect(reversal.correctionMinor >= 0n).toBe(true);
            expect(reversal.negativeBalance).toBe(reversal.bucket.qtyOnHand < 0n);
            b = reversal.bucket;
            qtySum -= receipt.qty;
            valueSum += reversal.correctionMinor - receipt.costMinor;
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
          expect(b.lastUnitCostMinor >= 0n).toBe(true);
          if (b.qtyOnHand > 0n) {
            expect(b.totalValueMinor >= 0n).toBe(true);
            expect(b.lastUnitCostMinor).toBe(roundHalfEven(b.totalValueMinor, b.qtyOnHand));
          }
        }
      }),
      { numRuns: 1_000 },
    );
  });

  it("once a shortfall is covered, the units left are worth their share of what was paid", () => {
    fc.assert(
      fc.property(receipts, qty, qty, cost, (lines, over, more, c) => {
        const held = stocked(lines);
        const short = issueStock(held, held.qtyOnHand + over).bucket;
        const q = over + more;
        const received = receiveStock(short, q, c);
        expect(received.bucket.qtyOnHand).toBe(more);
        expect(received.bucket.totalValueMinor).toBe(c - roundHalfEven(c * over, q));
      }),
    );
  });

  it("a shortfall covered in several parts is closed exactly, whatever each part cost", () => {
    fc.assert(
      fc.property(receipts, qty, fc.array(fc.tuple(qty, cost), { maxLength: 8 }), cost, (lines, over, parts, last) => {
        const held = stocked(lines);
        let b = issueStock(held, held.qtyOnHand + over).bucket;
        for (const [q, c] of parts) if (b.qtyOnHand + q < 0n) b = receiveStock(b, q, c).bucket;
        b = receiveStock(b, -b.qtyOnHand, last).bucket;
        expect(b.qtyOnHand).toBe(0n);
        expect(b.totalValueMinor).toBe(0n);
      }),
    );
  });

  it("units arriving on an empty store that owes money are worth what they cost, and the debt is the correction", () => {
    fc.assert(
      fc.property(qty, fc.bigInt({ min: 1n, max: 100_000_000n }), cost, cost, (q, debt, last, c) => {
        const empty: StockBucket = { qtyOnHand: 0n, totalValueMinor: -debt, lastUnitCostMinor: last };
        expect(receiveStock(empty, q, c)).toEqual({
          correctionMinor: debt,
          bucket: { qtyOnHand: q, totalValueMinor: c, lastUnitCostMinor: roundHalfEven(c, q) },
        });
      }),
    );
  });

  it("any operation repairs a store whose units were left at a value below zero", () => {
    const broken = fc
      .tuple(qty, fc.bigInt({ min: 1n, max: 100_000_000n }))
      .map(([q, debt]): StockBucket => ({ qtyOnHand: q, totalValueMinor: -debt, lastUnitCostMinor: roundHalfEven(-debt, q) }));
    fc.assert(
      fc.property(broken, qty, cost, (b, q, c) => {
        const debt = -b.totalValueMinor;
        const received = receiveStock(b, q, c);
        expect(received.correctionMinor).toBe(debt);
        expect(received.bucket.totalValueMinor).toBe(c);
        const issue = issueStock(b, q);
        expect(issue.correctionMinor).toBe(debt);
        expect(issue.costMinor).toBe(0n);
        expect(issue.bucket.totalValueMinor).toBe(0n);
        const counted = adjustStock(b, q);
        expect(counted.valueDeltaMinor).toBe(debt);
        expect(counted.bucket.totalValueMinor).toBe(0n);
      }),
    );
  });
});
