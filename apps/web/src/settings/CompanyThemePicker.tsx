import { useTranslation } from "react-i18next";
import type { CompanySettingsResponse } from "@routiq/contracts";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { useCommandLabel } from "@/commands/labels.js";
import { Button } from "@/components/ui/button";
import { ThemeChoice } from "./ThemeChoice.js";
import { useSetCompanyTheme } from "./useSetCompanyTheme.js";

/** The app's theme for everyone. It stays on the page, not in a dialog, so the app behind it can be judged. */
export function CompanyThemePicker({
  settings,
  client = commandClient,
}: {
  settings: CompanySettingsResponse;
  client?: CommandClient | undefined;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const saved = settings.theme ?? "ROUTIQ";
  const { tried, choose, save, saving, error } = useSetCompanyTheme(client);

  return (
    <div className="flex w-full flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t("settings.theme.hint")}</p>
      <ThemeChoice
        legend={t("settings.theme.title")}
        value={tried ?? saved}
        disabled={saving}
        error={error}
        onChoose={(theme) => choose(theme === saved ? undefined : theme)}
      />
      {tried !== undefined && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p role="status" className="mr-auto text-sm text-muted-foreground">
            {t("settings.theme.trying")}
          </p>
          <Button type="button" variant="outline" disabled={saving} onClick={() => choose(undefined)}>
            {label("set-company-theme", "dismiss")}
          </Button>
          <Button type="button" disabled={saving} onClick={() => void save(tried, settings.version)}>
            {label("set-company-theme", saving ? "submitting" : "submit")}
          </Button>
        </div>
      )}
    </div>
  );
}
