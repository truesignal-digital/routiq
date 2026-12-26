/**
 * Weighted-average stock valuation (#29, docs/specs/stock.md). XAF minor units,
 * exponent 0 — one franc is one minor unit, never divided by 100.
 *
 * A bucket (one per article and stock location) stores a ratio, never an
 * average: `qtyOnHand` and `totalValueMinor`. The average is derived and
 * rounded only where a movement needs a price. Quantities are whole numbers.
 * Everything is bigint, as the columns are.
 *
 * `lastUnitCostMinor` is a rounded snapshot of the average, refreshed whenever
 * an operation leaves the bucket with `qtyOnHand > 0`. It prices the part of an
 * issue that overdraws the bucket, and a count of a bucket that holds nothing.
 * It is never below zero.
 *
 * Units on hand are never worth less than 0, units arriving on a bucket below
 * zero close its shortfall first, and units arriving on an empty one that owes
 * money keep their price. When one of these rules moves a value that no
 * quantity explains, the operation returns it as `correctionMinor`: the command
 * posts it as its own movement, so the bucket stays the sum of its movements
 * and each movement keeps its own exact cost.
 */
export interface StockBucket {
  qtyOnHand: bigint;
  totalValueMinor: bigint;
  lastUnitCostMinor: bigint;
}

/** A bucket that never held stock: its shortfalls are priced 0. */
export const EMPTY_STOCK_BUCKET: StockBucket = {
  qtyOnHand: 0n,
  totalValueMinor: 0n,
  lastUnitCostMinor: 0n,
};

function refuse(message: string): never {
  throw new RangeError(message);
}

function requirePositive(name: string, value: bigint): void {
  if (value <= 0n) refuse(`${name} must be a positive whole number, got ${value}`);
}

/**
 * `numerator / denominator` rounded to the nearest integer, ties to the even
 * one. Half-up would bias expenses upward over thousands of movements.
 */
export function roundHalfEven(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) refuse("cannot divide by zero");
  // Bigint division truncates toward zero. Twice the remainder over the
  // denominator is -1, 0 or 1: the step away from zero when the fraction is at
  // least a half. On an exact half, the step is taken only from an odd quotient.
  const quotient = numerator / denominator;
  const twiceRemainder = (numerator % denominator) * 2n;
  const step = twiceRemainder / denominator;
  const tie = twiceRemainder % denominator === 0n;
  return tie && quotient % 2n === 0n ? quotient : quotient + step;
}

const atLeastZero = (value: bigint): bigint => (value < 0n ? 0n : value);

/** The next bucket, with the last unit cost refreshed when it holds stock. */
function settle(previous: StockBucket, qtyOnHand: bigint, totalValueMinor: bigint): StockBucket {
  return {
    qtyOnHand,
    totalValueMinor,
    lastUnitCostMinor:
      qtyOnHand > 0n ? roundHalfEven(totalValueMinor, qtyOnHand) : atLeastZero(previous.lastUnitCostMinor),
  };
}

/**
 * The value an operation may start from: units on hand left below zero by an
 * older entry count for 0, so they leave for nothing instead of for a negative
 * cost, and units that arrive keep what was paid for them.
 */
function soundValue({ qtyOnHand, totalValueMinor }: StockBucket): bigint {
  return qtyOnHand > 0n ? atLeastZero(totalValueMinor) : totalValueMinor;
}

export interface StockArrival {
  /** The value to post beside the arrival, in its own movement; 0 when there is none. */
  correctionMinor: bigint;
  bucket: StockBucket;
}

/**
 * Units arriving at an exact value. On a bucket below zero they first close the
 * shortfall: the part covered leaves at what it really cost instead of the
 * price booked when it was taken out, so the units left keep their share of
 * what was paid. A bucket that holds no unit and still owes money, which only a
 * receipt taken back leaves, comes up to 0 first: nothing is left there to owe
 * it, and the units arriving did not cost less for it.
 */
function arrive(bucket: StockBucket, qty: bigint, valueMinor: bigint): StockArrival {
  const { qtyOnHand, totalValueMinor } = bucket;
  const shortfall = qtyOnHand < 0n ? -qtyOnHand : 0n;
  const covered = qty < shortfall ? qty : shortfall;
  const booked = covered === 0n ? 0n : roundHalfEven(-totalValueMinor * covered, shortfall);
  const actual = roundHalfEven(valueMinor * covered, qty);
  const nextQty = qtyOnHand + qty;
  const start = qtyOnHand < 0n ? totalValueMinor : atLeastZero(totalValueMinor);
  const next = settle(bucket, nextQty, start + valueMinor + booked - actual);
  return { correctionMinor: next.totalValueMinor - totalValueMinor - valueMinor, bucket: next };
}

/** A receipt adds its quantity and its exact cost, and closes a shortfall first (`arrive`). */
export function receiveStock(bucket: StockBucket, qty: bigint, costMinor: bigint): StockArrival {
  requirePositive("received quantity", qty);
  if (costMinor < 0n) refuse(`receipt cost must not be negative, got ${costMinor}`);
  return arrive(bucket, qty, costMinor);
}

export interface StockIssue {
  /** The issue's whole cost: `availableCostMinor + shortfallCostMinor`. */
  costMinor: bigint;
  /** The quantity the bucket held, drawn at its average. */
  availableQty: bigint;
  availableCostMinor: bigint;
  /** The quantity beyond the balance, priced at `lastUnitCostMinor`. */
  shortfallQty: bigint;
  shortfallCostMinor: bigint;
  /** The issue took the balance below zero. */
  negativeBalance: boolean;
  /** What brought units held below 0 up to 0 before they left; 0 on a sound bucket. */
  correctionMinor: bigint;
  bucket: StockBucket;
}

/**
 * An issue draws `roundHalfEven(totalValue × qty / qtyOnHand)` as one cost, so
 * issuing the whole balance takes exactly its value and lands on 0/0. An issue
 * beyond the balance splits: the available part takes all remaining value, the
 * shortfall is priced at the last unit cost (0 for a never-stocked article), and
 * the bucket goes negative in both quantity and value.
 */
export function issueStock(bucket: StockBucket, qty: bigint): StockIssue {
  requirePositive("issued quantity", qty);
  const { qtyOnHand } = bucket;
  const totalValueMinor = soundValue(bucket);
  const correctionMinor = totalValueMinor - bucket.totalValueMinor;
  if (qty <= qtyOnHand) {
    const costMinor = roundHalfEven(totalValueMinor * qty, qtyOnHand);
    return {
      costMinor,
      availableQty: qty,
      availableCostMinor: costMinor,
      shortfallQty: 0n,
      shortfallCostMinor: 0n,
      negativeBalance: false,
      correctionMinor,
      bucket: settle(bucket, qtyOnHand - qty, totalValueMinor - costMinor),
    };
  }
  const holds = qtyOnHand > 0n;
  const availableQty = holds ? qtyOnHand : 0n;
  const availableCostMinor = holds ? totalValueMinor : 0n;
  const shortfallQty = qty - availableQty;
  const shortfallCostMinor = atLeastZero(bucket.lastUnitCostMinor) * shortfallQty;
  const costMinor = availableCostMinor + shortfallCostMinor;
  return {
    costMinor,
    availableQty,
    availableCostMinor,
    shortfallQty,
    shortfallCostMinor,
    negativeBalance: true,
    correctionMinor,
    bucket: settle(bucket, qtyOnHand - qty, totalValueMinor - costMinor),
  };
}

/** The issue a return is made against, and what was already returned from it. */
export interface IssuedStock {
  qty: bigint;
  costMinor: bigint;
  returnedQty: bigint;
}

export interface StockReturn {
  /** This return's value; the returns of one issue sum to its cost when all of it comes back. */
  valueMinor: bigint;
  /** The quantity of the issue still out after this return. */
  remainingQty: bigint;
  /** As a receipt's (`StockArrival`). */
  correctionMinor: bigint;
  bucket: StockBucket;
}

/**
 * A return is priced cumulatively against the issue it reverses:
 * `round(issueCost × (returnedBefore + qty) / issueQty) − round(issueCost × returnedBefore / issueQty)`,
 * so any sequence of partial returns that brings the whole issue back sums to
 * exactly its cost. A return beyond the issue's net remaining quantity is refused.
 */
export function returnStock(bucket: StockBucket, issued: IssuedStock, qty: bigint): StockReturn {
  requirePositive("returned quantity", qty);
  requirePositive("issued quantity", issued.qty);
  if (issued.returnedQty < 0n) refuse(`already returned quantity must not be negative, got ${issued.returnedQty}`);
  const remainingQty = issued.qty - issued.returnedQty - qty;
  if (remainingQty < 0n) {
    refuse(`cannot return ${qty}: only ${issued.qty - issued.returnedQty} of the issue remain`);
  }
  const valueMinor =
    roundHalfEven(issued.costMinor * (issued.returnedQty + qty), issued.qty) -
    roundHalfEven(issued.costMinor * issued.returnedQty, issued.qty);
  return { valueMinor, remainingQty, ...arrive(bucket, qty, valueMinor) };
}

/** Units that left one store together and reach the other in one or several parts. */
export interface CarriedStock {
  qty: bigint;
  valueMinor: bigint;
  /** Units of it already accounted for, at the destination or by a settlement. */
  accountedQty: bigint;
}

/**
 * The value `qty` of the carried units take with them, priced cumulatively as a
 * return is, so the parts sum to exactly the carried value once every unit is
 * accounted for.
 */
export function carriedShare(carried: CarriedStock, qty: bigint): bigint {
  requirePositive("moved quantity", qty);
  requirePositive("carried quantity", carried.qty);
  if (carried.accountedQty < 0n) refuse(`accounted quantity must not be negative, got ${carried.accountedQty}`);
  const after = carried.accountedQty + qty;
  if (after > carried.qty) refuse(`cannot move ${qty}: only ${carried.qty - carried.accountedQty} are in transit`);
  return (
    roundHalfEven(carried.valueMinor * after, carried.qty) -
    roundHalfEven(carried.valueMinor * carried.accountedQty, carried.qty)
  );
}

export interface StockAdjustment {
  /** `counted − qtyOnHand`: positive is found stock, negative is shrinkage. */
  deltaQty: bigint;
  /** The signed value posted with the adjustment. */
  valueDeltaMinor: bigint;
  bucket: StockBucket;
}

/**
 * A count sets the quantity. The difference is valued at the current average
 * when the bucket holds stock. A bucket at or below zero has no average: what
 * was counted is worth the last unit cost, else 0. A count of zero sets the
 * value to exactly 0: an empty bin is worth zero francs, and the residual value
 * posts out with the adjustment. Units held at a value below zero come up to 0,
 * so even a count that matches may carry a value.
 */
export function adjustStock(bucket: StockBucket, countedQty: bigint): StockAdjustment {
  if (countedQty < 0n) refuse(`counted quantity must not be negative, got ${countedQty}`);
  const { qtyOnHand } = bucket;
  const deltaQty = countedQty - qtyOnHand;
  const held = soundValue(bucket);
  const countedValueMinor =
    countedQty === 0n
      ? 0n
      : qtyOnHand > 0n
        ? held + roundHalfEven(held * deltaQty, qtyOnHand)
        : atLeastZero(bucket.lastUnitCostMinor) * countedQty;
  return {
    deltaQty,
    valueDeltaMinor: countedValueMinor - bucket.totalValueMinor,
    bucket: settle(bucket, countedQty, countedValueMinor),
  };
}

/** The receipt a reversal takes back: its quantity and its exact cost. */
export interface ReceivedStock {
  qty: bigint;
  costMinor: bigint;
}

export interface StockReceiptReversal {
  /** The signed quantity of the reversal: the receipt's quantity, negated. */
  deltaQty: bigint;
  /** The signed value of the reversal: the receipt's own cost, negated, never the average. */
  valueDeltaMinor: bigint;
  /** The reversal left fewer than zero units, as an overdrawing issue does. */
  negativeBalance: boolean;
  /** What keeps the units left at 0 or more; 0 when they still have a value. */
  correctionMinor: bigint;
  bucket: StockBucket;
}

/**
 * Reverses a whole receipt at the receipt's own value (docs/specs/stock.md,
 * `reverse-stock-receipt`): the quantity and the exact cost it added come back
 * out, whatever the average is now, so a receipt and its reversal sum to zero
 * in both. Parts of the receipt may already have been issued, so the bucket may
 * go below zero; that is flagged, never refused, as an overdrawing issue is.
 * Units that stay behind with less than nothing come up to 0.
 */
export function reverseStockReceipt(bucket: StockBucket, receipt: ReceivedStock): StockReceiptReversal {
  requirePositive("received quantity", receipt.qty);
  if (receipt.costMinor < 0n) refuse(`receipt cost must not be negative, got ${receipt.costMinor}`);
  const qtyOnHand = bucket.qtyOnHand - receipt.qty;
  const total = soundValue(bucket) - receipt.costMinor;
  const next = settle(bucket, qtyOnHand, qtyOnHand > 0n ? atLeastZero(total) : total);
  return {
    deltaQty: -receipt.qty,
    valueDeltaMinor: -receipt.costMinor,
    negativeBalance: qtyOnHand < 0n,
    correctionMinor: next.totalValueMinor - bucket.totalValueMinor + receipt.costMinor,
    bucket: next,
  };
}

/**
 * The average price a list shows for a part (#760): its value over its
 * quantity, rounded half-even. For display only: never stored, never summed
 * (a total adds the exact values). Null when nothing is on hand, a balance
 * below zero included: there is nothing to average, only a shortfall to count.
 */
export function displayedAverageUnitCost(qtyOnHand: bigint, totalValueMinor: bigint): bigint | null {
  if (qtyOnHand <= 0n) return null;
  return roundHalfEven(totalValueMinor, qtyOnHand);
}
