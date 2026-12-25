import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CompanyColour, CompanyLogo, CompanySettingsResponse } from "@routiq/contracts";
import type { CommandClient } from "@/commands/instance.js";
import { useCommandLabel } from "@/commands/labels.js";
import { CompanyLogoImage } from "@/components/brand/company-logo";
import { ErrorState, LoadingState } from "@/components/page";
import { Fact, FactsSection } from "@/components/record-page.js";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { startOfSentence } from "../lib/format.js";
import { ColourSample, CompanyColourForm, useColourName } from "./CompanyColourForm.js";
import { CompanyNameForm, RemoveLogoForm } from "./CompanyDetailsForms.js";
import { CompanyLogoForm } from "./CompanyLogoForm.js";
import { useCompanySettings, useLogoColours } from "./useCompanySettings.js";

type Editing = "name" | "logo" | "removeLogo" | "colour";

const NONE: readonly CompanyColour[] = [];

/** One setting: what stands now, and the buttons that change it. */
function SettingCard({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        {children}
        {actions !== undefined && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
      </CardContent>
    </Card>
  );
}

interface ColourProps {
  settings: CompanySettingsResponse;
  client?: CommandClient | undefined;
  editing: boolean;
  onEdit: () => void;
  onDismiss: () => void;
}

/** The app's colour. Without a logo there is nothing to choose from, only ROUTIQ's to go back to. */
function ColourSetting({
  settings,
  offered = NONE,
  hint,
  ...props
}: ColourProps & { offered?: readonly CompanyColour[] | undefined; hint?: string | undefined }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const nameOf = useColourName();
  const canChange = offered.length > 0 || settings.colour !== null;
  return (
    <SettingCard
      title={t("settings.colour.title")}
      actions={
        canChange ? (
          <Button type="button" variant="outline" onClick={props.onEdit}>
            {label("set-company-colour")}
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-2">
        <p className="flex items-center gap-3">
          <ColourSample colour={settings.colour} />
          {nameOf(settings.colour)}
        </p>
        {hint !== undefined && <p className="text-sm text-muted-foreground">{hint}</p>}
      </div>
      {props.editing && canChange && (
        <CompanyColourForm settings={settings} offered={offered} client={props.client} onDismiss={props.onDismiss} />
      )}
    </SettingCard>
  );
}

/** `proposed` opens the choice by itself, right after a logo is saved, when it has colours to offer. */
function LogoColourSetting({ logo, proposed, ...props }: ColourProps & { logo: CompanyLogo; proposed: boolean }) {
  const { t } = useTranslation();
  const { data: offered } = useLogoColours(logo);
  const none = offered?.length === 0;
  return (
    <ColourSetting
      {...props}
      editing={offered !== undefined && (props.editing || (proposed && !none))}
      offered={offered}
      hint={none ? t("settings.colour.noneInLogo") : undefined}
    />
  );
}

/** Company settings → Company: its logo, its name, and what ROUTIQ set for it (#889). */
export function CompanySection({ client }: { client?: CommandClient | undefined }) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const { data: settings, isPending, isError, refetch } = useCompanySettings();
  const [editing, setEditing] = useState<Editing>();
  /** The logo's id before a new one was saved: its colours are offered once the new one is read. */
  const [replaced, setReplaced] = useState<string | null>();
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
  const newLogo = replaced !== undefined && settings.logo !== null && settings.logo.artifactId !== replaced;
  const colour = {
    settings,
    client,
    editing: editing === "colour",
    onEdit: () => setEditing("colour"),
    onDismiss: () => {
      setEditing(undefined);
      setReplaced(undefined);
    },
  };

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <SettingCard
        title={t("settings.logo.title")}
        actions={
          settings.logo === null ? (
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
          )
        }
      >
        {settings.logo === null ? (
          <p className="text-muted-foreground">{t("settings.logo.none")}</p>
        ) : (
          <CompanyLogoImage logo={settings.logo} name={settings.name} max={{ width: 260, height: 64 }} />
        )}
      </SettingCard>

      {settings.logo === null ? (
        <ColourSetting {...colour} hint={t("settings.colour.noLogo")} />
      ) : (
        <LogoColourSetting {...colour} logo={settings.logo} proposed={newLogo && editing === undefined} />
      )}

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
      {editing === "logo" && <CompanyLogoForm {...edited} onSaved={() => setReplaced(settings.logo?.artifactId ?? null)} />}
      {editing === "removeLogo" && <RemoveLogoForm {...edited} />}
    </div>
  );
}
