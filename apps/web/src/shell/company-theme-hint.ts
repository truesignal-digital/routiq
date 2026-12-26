import type { CompanyTheme } from "@routiq/contracts";
import { isCompanyTheme } from "@/lib/theme.js";

/**
 * The company's theme, remembered on this device so a reload opens in it
 * instead of turning from ROUTIQ's to the company's when the member arrives.
 */
const hintKey = (workspaceSlug: string) => `routiq.company-theme.${workspaceSlug}`;

export function readThemeHint(workspaceSlug: string | undefined): CompanyTheme | undefined {
  if (workspaceSlug === undefined) return undefined;
  try {
    const theme = localStorage.getItem(hintKey(workspaceSlug));
    return isCompanyTheme(theme) ? theme : undefined;
  } catch {
    return undefined;
  }
}

export function writeThemeHint(workspaceSlug: string, theme: CompanyTheme | undefined): void {
  try {
    if (theme === undefined) localStorage.removeItem(hintKey(workspaceSlug));
    else localStorage.setItem(hintKey(workspaceSlug), theme);
  } catch {
    // Storage refused: the first draw is in ROUTIQ's theme, as without a hint.
  }
}
