import { useEffect, useState } from "react";
import type { CompanyTheme, SetCompanyThemePayload } from "@routiq/contracts";
import type { CommandClient } from "@/commands/instance.js";
import { createCommandIntent } from "@/commands/intent.js";
import { notifyCommandSuccess } from "@/lib/notify.js";
import { tryCompanyTheme } from "../shell/company-theme.js";
import { useRefreshCompanySettings } from "./useCompanySettings.js";

/**
 * Trying a theme and saving it, for the first proposal and Company settings
 * alike. The whole app wears what is being tried until the server's own answer
 * says so too, or it is put back, or left.
 */
export function useSetCompanyTheme(client: CommandClient) {
  const refresh = useRefreshCompanySettings();
  const [intent] = useState(() => createCommandIntent<SetCompanyThemePayload>(client, "set-company-theme", 1));
  const [tried, setTried] = useState<CompanyTheme>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    tryCompanyTheme(tried);
    return () => tryCompanyTheme(undefined);
  }, [tried]);

  function choose(theme: CompanyTheme | undefined) {
    setTried(theme);
    setError(undefined);
  }

  async function save(theme: CompanyTheme, version: number) {
    setSaving(true);
    setError(undefined);
    const result = await intent.submit({ theme }, { expectedVersion: version });
    if (!result.ok) {
      setSaving(false);
      setError(result.code);
      if (result.code === "VERSION_CONFLICT") void refresh();
      return;
    }
    notifyCommandSuccess("settings", "themeSaved");
    await refresh();
    setTried(undefined);
    setSaving(false);
  }

  return { tried, choose, save, saving, error };
}
