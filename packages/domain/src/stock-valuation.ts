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

/** The next bucket, with the last unit cost refreshed when it holds stock. */
function settle(previous: StockBucket, qtyOnHand: bigint, totalValueMinor: bigint): StockBucket {
  return {
    qtyOnHand,
    totalValueMinor,
    lastUnitCostMinor:
      qtyOnHand > 0n ? roundHalfEven(totalValueMinor, qtyOnHand) : previous.lastUnitCostMinor,
  };
}

/** A receipt adds its quantity and its exact cost; nothing is rounded. */
export function receiveStock(bucket: StockBucket, qty: bigint, costMinor: bigint): StockBucket {
  requirePositive("received quantity", qty);
  if (costMinor < 0n) refuse(`receipt cost must not be negative, got ${costMinor}`);
  return settle(bucket, bucket.qtyOnHand + qty, bucket.totalValueMinor + costMinor);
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
  const { qtyOnHand, totalValueMinor } = bucket;
  if (qty <= qtyOnHand) {
    const costMinor = roundHalfEven(totalValueMinor * qty, qtyOnHand);
    return {
      costMinor,
      availableQty: qty,
      availableCostMinor: costMinor,
      shortfallQty: 0n,
      shortfallCostMinor: 0n,
      negativeBalance: false,
      bucket: settle(bucket, qtyOnHand - qty, totalValueMinor - costMinor),
    };
  }
  const holds = qtyOnHand > 0n;
  const availableQty = holds ? qtyOnHand : 0n;
  const availableCostMinor = holds ? totalValueMinor : 0n;
  const shortfallQty = qty - availableQty;
  const shortfallCostMinor = bucket.lastUnitCostMinor * shortfallQty;
  const costMinor = availableCostMinor + shortfallCostMinor;
  return {
    costMinor,
    availableQty,
    availableCostMinor,
    shortfallQty,
    shortfallCostMinor,
    negativeBalance: true,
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
  return {
    valueMinor,
    remainingQty,
    bucket: settle(bucket, bucket.qtyOnHand + qty, bucket.totalValueMinor + valueMinor),
  };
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
 * when the bucket holds stock, else at the last unit cost, else 0. A count of
 * zero sets the value to exactly 0: an empty bin is worth zero francs, and the
 * residual value posts out with the adjustment. This also heals a negative bucket.
 */
export function adjustStock(bucket: StockBucket, countedQty: bigint): StockAdjustment {
  if (countedQty < 0n) refuse(`counted quantity must not be negative, got ${countedQty}`);
  const { qtyOnHand, totalValueMinor } = bucket;
  const deltaQty = countedQty - qtyOnHand;
  const valueDeltaMinor =
    countedQty === 0n
      ? -totalValueMinor
      : qtyOnHand > 0n
        ? roundHalfEven(totalValueMinor * deltaQty, qtyOnHand)
        : bucket.lastUnitCostMinor * deltaQty;
  return {
    deltaQty,
    valueDeltaMinor,
    bucket: settle(bucket, countedQty, totalValueMinor + valueDeltaMinor),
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
  /** The reversal left the bucket below zero in quantity or in value. */
  negativeBalance: boolean;
  bucket: StockBucket;
}

/**
 * Reverses a whole receipt at the receipt's own value (docs/specs/stock.md,
 * `reverse-stock-receipt`): the quantity and the exact cost it added come back
 * out, whatever the average is now, so a receipt and its reversal sum to zero
 * in both. Parts of the receipt may already have been issued, so the bucket may
 * go below zero; that is flagged, never refused, as an overdrawing issue is.
 */
export function reverseStockReceipt(bucket: StockBucket, receipt: ReceivedStock): StockReceiptReversal {
  requirePositive("received quantity", receipt.qty);
  if (receipt.costMinor < 0n) refuse(`receipt cost must not be negative, got ${receipt.costMinor}`);
  const qtyOnHand = bucket.qtyOnHand - receipt.qty;
  const totalValueMinor = bucket.totalValueMinor - receipt.costMinor;
  return {
    deltaQty: -receipt.qty,
    valueDeltaMinor: -receipt.costMinor,
    negativeBalance: qtyOnHand < 0n || totalValueMinor < 0n,
    bucket: settle(bucket, qtyOnHand, totalValueMinor),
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
