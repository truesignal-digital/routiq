import { useLayoutEffect } from "react";
import { COMPANY_COLOUR_SHADES, type CompanyColour, type CompanyColourShade, type MeResponse } from "@routiq/contracts";
import { useActiveSession } from "@/auth/store.js";

/**
 * The company's colour, remembered on this device so a reload opens in it
 * instead of turning from black to green when the member arrives.
 */
const hintKey = (workspaceSlug: string) => `routiq.company-colour.${workspaceSlug}`;

const isShade = (value: string | undefined): value is CompanyColourShade =>
  COMPANY_COLOUR_SHADES.some((shade) => shade === value);

export function readColourHint(workspaceSlug: string | undefined): CompanyColour | undefined {
  if (workspaceSlug === undefined) return undefined;
  try {
    const [shade, hue] = localStorage.getItem(hintKey(workspaceSlug))?.split(" ") ?? [];
    return isShade(shade) && /^\d{1,3}$/.test(hue ?? "") ? { shade, hue: Number(hue) } : undefined;
  } catch {
    return undefined;
  }
}

function writeColourHint(workspaceSlug: string, colour: CompanyColour | undefined): void {
  try {
    if (colour === undefined) localStorage.removeItem(hintKey(workspaceSlug));
    else localStorage.setItem(hintKey(workspaceSlug), `${colour.shade} ${colour.hue}`);
  } catch {
    // Storage refused: the first draw is in ROUTIQ's colours, as without a hint.
  }
}

/** Draws the app in the company's colour while its shell is open; sign-in stays ROUTIQ's. */
export function useCompanyColour(me: MeResponse | undefined): void {
  const workspaceSlug = useActiveSession()?.workspaceSlug;
  const colour = me === undefined ? readColourHint(workspaceSlug) : me.companyColour;
  const hue = colour?.hue;
  const shade = colour?.shade;

  useLayoutEffect(() => {
    if (hue === undefined || shade === undefined) return;
    const root = document.documentElement;
    root.dataset.companyColour = shade;
    root.style.setProperty("--company-hue", String(hue));
    return () => {
      delete root.dataset.companyColour;
      root.style.removeProperty("--company-hue");
    };
  }, [hue, shade]);

  useLayoutEffect(() => {
    if (me !== undefined && workspaceSlug !== undefined) writeColourHint(workspaceSlug, me.companyColour);
  }, [me, workspaceSlug]);
}
