import { ReadRefusal } from "./read-gate.js";

const SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * A bigint amount as the wire's safe integer. A total of accepted amounts can
 * pass what a safe integer holds (#799); the read then refuses with
 * TOTAL_TOO_LARGE rather than show a rounded figure or crash.
 */
export const serializeMinor = (value: bigint): number => {
  if (value > SAFE || value < -SAFE) throw new ReadRefusal(422, "TOTAL_TOO_LARGE");
  return Number(value);
};
