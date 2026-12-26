/**
 * Each part as a whole percent of the total, so that the parts add up to 100:
 * rounded down, then the points left over go to the largest remainders. When
 * the parts are not the whole, or one is below zero, each is just rounded.
 */
export function wholeShares(parts: readonly number[], total: number): number[] {
  const shares = parts.map((part) => (total > 0 ? Math.min(100, Math.max(0, (part / total) * 100)) : 0));
  const whole = total > 0 && parts.every((part) => part >= 0) && parts.reduce((sum, part) => sum + part, 0) === total;
  if (!whole) return shares.map(Math.round);
  const rounded = shares.map(Math.floor);
  const left = 100 - rounded.reduce((sum, share) => sum + share, 0);
  const byRemainder = shares.map((share, index) => ({ index, remainder: share % 1 })).sort((a, b) => b.remainder - a.remainder);
  for (const { index } of byRemainder.slice(0, left)) rounded[index] = (rounded[index] ?? 0) + 1;
  return rounded;
}
