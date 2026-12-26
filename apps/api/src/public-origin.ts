/**
 * `PUBLIC_URL` as an origin. Undefined when it is not set or is not a web
 * address: whatever is printed with it cannot be corrected afterwards.
 */
export function publicOrigin(value: string | undefined): string | undefined {
  if (value === undefined || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined;
}
