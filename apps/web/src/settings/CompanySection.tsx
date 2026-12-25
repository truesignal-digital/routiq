import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CommandClient } from "@/commands/instance.js";
import { useCommandLabel } from "@/commands/labels.js";
import { CompanyLogoImage } from "@/components/brand/company-logo";
import { ErrorState, LoadingState } from "@/components/page";
import { Fact, FactsSection } from "@/components/record-page.js";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { startOfSentence } from "../lib/format.js";
import { CompanyNameForm, RemoveLogoForm } from "./CompanyDetailsForms.js";
import { CompanyLogoForm } from "./CompanyLogoForm.js";
import { CompanyThemePicker } from "./CompanyThemePicker.js";
import { useCompanySettings } from "./useCompanySettings.js";

type Editing = "name" | "logo" | "removeLogo";

/** One setting: what stands now, and the buttons that change it. */
function SettingCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">{children}</CardContent>
    </Card>
  );
}

/** Company settings → Company: its logo, its theme, its name, and what ROUTIQ set for it (#889). */
export function CompanySection({ client }: { client?: CommandClient | undefined }) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const { data: settings, isPending, isError, refetch } = useCompanySettings();
  const [editing, setEditing] = useState<Editing>();
  const close = () => setEditing(undefined);

  if (isPending) return <LoadingState label={t("settings.loading")} rows={3} />;
  if (isError || settings === undefined) {
    return (
      <ErrorState
        message={t("settings.loadFailed")}
        retryLabel={t("settings.retry")}
        onRetry={() => void refetch()}
      />
    );
  }

  const currency = new Intl.DisplayNames([i18n.language], { type: "currency" }).of(settings.currency) ?? "";
  const edited = { settings, client, onDismiss: close };

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <SettingCard title={t("settings.logo.title")}>
        {settings.logo === null ? (
          <p className="text-muted-foreground">{t("settings.logo.none")}</p>
        ) : (
          <CompanyLogoImage logo={settings.logo} name={settings.name} max={{ width: 260, height: 64 }} />
        )}
        <div className="flex shrink-0 flex-wrap gap-2">
          {settings.logo === null ? (
            <Button type="button" onClick={() => setEditing("logo")}>
              {label("set-company-logo")}
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => setEditing("logo")}>
                {label({ command: "set-company-logo", intent: "replace" })}
              </Button>
              <Button type="button" variant="outline" onClick={() => setEditing("removeLogo")}>
                {label("remove-company-logo")}
              </Button>
            </>
          )}
        </div>
      </SettingCard>

      <SettingCard title={t("settings.theme.title")}>
        <CompanyThemePicker settings={settings} client={client} />
      </SettingCard>

      <FactsSection
        title={t("settings.company.details")}
        aside={
          <Button type="button" variant="outline" onClick={() => setEditing("name")}>
            {label("update-company-details")}
          </Button>
        }
      >
        <Fact label={t("settings.company.name")} value={settings.name} />
        <Fact label={t("settings.company.code")} value={settings.slug} />
        <Fact label={t("settings.company.currency")} value={`${startOfSentence(currency, i18n.language)} (${settings.currency})`} />
        <Fact label={t("settings.company.timezone")} value={settings.timezone} />
      </FactsSection>
      <p className="text-xs text-muted-foreground">{t("settings.company.fixed")}</p>

      {editing === "name" && <CompanyNameForm {...edited} />}
      {editing === "logo" && <CompanyLogoForm {...edited} />}
      {editing === "removeLogo" && <RemoveLogoForm {...edited} />}
    </div>
  );
}
