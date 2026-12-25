/**
 * Whether the company has its own logo, remembered on this device so the first
 * draw after a reload leaves the logo's room empty instead of showing ROUTIQ's
 * and then swapping it. Only yes or no: the logo itself is never kept.
 */
const hintKey = (workspaceSlug: string) => `routiq.company-logo.${workspaceSlug}`;

export function readLogoHint(workspaceSlug: string | undefined): boolean {
  if (workspaceSlug === undefined) return false;
  try {
    return localStorage.getItem(hintKey(workspaceSlug)) !== null;
  } catch {
    return false;
  }
}

export function writeLogoHint(workspaceSlug: string, hasLogo: boolean): void {
  try {
    if (hasLogo) localStorage.setItem(hintKey(workspaceSlug), "1");
    else localStorage.removeItem(hintKey(workspaceSlug));
  } catch {
    // Storage refused: the first draw shows ROUTIQ's logo, as without a hint.
  }
}
