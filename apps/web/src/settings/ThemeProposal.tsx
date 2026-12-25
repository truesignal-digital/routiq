import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { useCommandLabel } from "@/commands/labels.js";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { canManageCompanySettings } from "./permissions.js";
import { ThemeChoice, useThemeName } from "./ThemeChoice.js";
import { useCompanySettings } from "./useCompanySettings.js";
import { useSetCompanyTheme } from "./useSetCompanyTheme.js";

/**
 * Asks who runs the company, once, which look they want. Any answer is saved
 * for the company, ROUTIQ's own included, so nobody is asked again.
 */
export function ThemeProposal({ client = commandClient }: { client?: CommandClient }) {
  const me = useMeContext();
  if (me === undefined || me.companyTheme !== undefined || !canManageCompanySettings(me.role)) return null;
  return <Proposal client={client} />;
}

function Proposal({ client }: { client: CommandClient }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const nameOf = useThemeName();
  const { data: settings } = useCompanySettings();
  const { tried, choose, save, saving, error } = useSetCompanyTheme(client);
  const waiting = saving || settings === undefined;

  return (
    <Card data-slot="theme-proposal">
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">{t("settings.theme.proposal.title")}</h2>
        </CardTitle>
        <CardDescription>{t("settings.theme.proposal.body")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ThemeChoice
          legend={t("settings.theme.title")}
          value={tried ?? "ROUTIQ"}
          disabled={saving}
          error={error}
          onChoose={(theme) => choose(theme === "ROUTIQ" ? undefined : theme)}
        />
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={waiting}
            onClick={() => settings !== undefined && void save("ROUTIQ", settings.version)}
          >
            {label({ command: "set-company-theme", intent: "keep" })}
          </Button>
          {tried !== undefined && (
            <Button
              type="button"
              disabled={waiting}
              onClick={() => settings !== undefined && void save(tried, settings.version)}
            >
              {saving
                ? label("set-company-theme", "submitting")
                : t("settings.theme.proposal.use", { theme: nameOf(tried) })}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
