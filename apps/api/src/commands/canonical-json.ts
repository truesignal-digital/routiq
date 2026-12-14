/**
 * The canonical JSON of a payload: object keys sorted, undefined members
 * dropped, so the same payload always gives the same text whatever order its
 * keys arrived in. Idempotency compares retries by this text (or by its keyed
 * fingerprint, payload-fingerprint.ts), so two orderings of one payload must
 * never differ, and two different payloads must never collide.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/**
 * Keys sort by localeCompare first, so fingerprints stored before ties were
 * broken keep their value, then by UTF-16 code units. localeCompare calls some
 * distinct keys equal ("" and "\u0000", "a" and "a\u200b", the precomposed and
 * combining "e" with an acute accent); with localeCompare alone, the order such
 * keys arrived in leaked into the fingerprint.
 */
function compareKeys(left: string, right: string): number {
  const byLocale = left.localeCompare(right);
  if (byLocale !== 0) return byLocale;
  // Keys of one object are never equal, so code units always decide.
  return left < right ? -1 : 1;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter((entry) => entry[1] !== undefined)
        .sort(([left], [right]) => compareKeys(left, right))
        .map(([key, entryValue]) => [key, canonicalize(entryValue)]),
    );
  }
  return value;
}
