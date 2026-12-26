import { useLayoutEffect, useSyncExternalStore } from "react";
import type { CompanyTheme, MeResponse } from "@routiq/contracts";
import { useActiveSession } from "@/auth/store.js";
import { showCompanyTheme } from "@/lib/theme.js";
import { readThemeHint, writeThemeHint } from "./company-theme-hint.js";

let tried: CompanyTheme | undefined;
const listeners = new Set<() => void>();

/** Shows a theme on this screen only, before it is saved for everyone; undefined goes back to the company's. */
export function tryCompanyTheme(theme: CompanyTheme | undefined): void {
  if (tried === theme) return;
  tried = theme;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Draws the app in the company's theme while its shell is open; sign-in stays ROUTIQ's. */
export function useCompanyTheme(me: MeResponse | undefined): void {
  const workspaceSlug = useActiveSession()?.workspaceSlug;
  const trying = useSyncExternalStore(subscribe, () => tried);
  const theme = trying ?? (me === undefined ? readThemeHint(workspaceSlug) : me.companyTheme);

  useLayoutEffect(() => {
    showCompanyTheme(theme);
    return () => showCompanyTheme(undefined);
  }, [theme]);

  useLayoutEffect(() => {
    if (me !== undefined && workspaceSlug !== undefined) writeThemeHint(workspaceSlug, me.companyTheme);
  }, [me, workspaceSlug]);
}
