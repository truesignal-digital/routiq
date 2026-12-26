/** Text found anywhere, for ILIKE. `%` and `_` are its wildcards; somebody typing them means the character. */
export function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, "\\$&")}%`;
}
