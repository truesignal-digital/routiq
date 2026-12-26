import { useRef, useState, type ReactNode } from "react";
import { KeyRound, Loader2, Lock } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Role } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { RoutiqMark } from "@/components/brand/routiq-logo";
import { PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { Fact } from "@/components/record-page.js";
import { SegmentedChoice } from "@/components/segmented-choice";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { chooseLanguage } from "@/i18n/choose-language.js";
import type { AppLanguage } from "@/i18n/language.js";
import { closeToast, notifyLanguageFailed } from "@/lib/notify.js";
import { useBranchScopeLabel } from "@/members/BranchScopeField.js";
import { ChangeMyPinForm } from "@/members/ChangeMyPinForm.js";
import { IdentityHeader } from "@/members/IdentityHeader.js";
import { useAssetRegistrationReference } from "@/reference/asset-registration.js";
import { appVersion } from "@/telemetry/index.js";

// The language names stay in their own language, whatever the UI is in.
const LANGUAGES = [
  { value: "fr-CM", lang: "fr", label: "Français" },
  { value: "en", lang: "en", label: "English" },
] as const;

/** role-config: who may change this person's name, role and branches (ADR-0009). */
const CHANGED_BY: Record<Role, "vendor" | "director" | "administrator"> = {
  DIRECTOR: "vendor",
  ADMIN: "director",
  FINANCE: "director",
  CASHIER: "administrator",
  TECHNICIAN: "administrator",
  DRIVER: "administrator",
};

function SettingsCard({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">{title}</h2>
        </CardTitle>
        {hint !== undefined && <p className="text-sm text-muted-foreground">{hint}</p>}
      </CardHeader>
      <CardContent className="flex flex-col gap-5">{children}</CardContent>
    </Card>
  );
}

/** Per-person settings, opened from the name menu. Language is still per device (#358). */
export function MySettingsScreen() {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const scopeLabel = useBranchScopeLabel(useAssetRegistrationReference().data?.branches);
  const [changingPin, setChangingPin] = useState(false);
  const [downloading, setDownloading] = useState<AppLanguage>();
  const failure = useRef<string>(undefined);

  async function pickLanguage(language: AppLanguage) {
    if (downloading !== undefined) return;
    if (failure.current !== undefined) closeToast(failure.current);
    setDownloading(language);
    try {
      await chooseLanguage(i18n, language);
    } catch {
      failure.current = notifyLanguageFailed();
    } finally {
      setDownloading(undefined);
    }
  }

  return (
    <PageContainer>
      <PageHeader title={t("mySettings.title")} />

      <div className="mt-6 grid items-start gap-4 lg:grid-cols-2">
        {me && (
          <SettingsCard title={t("mySettings.account")}>
            <IdentityHeader name={me.displayName} line={me.workspaceName} />
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
              <Fact label={t("users.columns.role")} value={t(`users.roles.${me.role}`)} />
              <Fact label={t("users.columns.branchScope")} value={scopeLabel(me.branchScope)} />
            </dl>
            <p className="flex items-start gap-2 border-t pt-4 text-sm text-muted-foreground">
              <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
              {t(`mySettings.changedBy.${CHANGED_BY[me.role]}`)}
            </p>
          </SettingsCard>
        )}

        <div className="flex flex-col gap-4">
          <SettingsCard title={t("mySettings.display")} hint={t("mySettings.thisDevice")}>
            <div>
              <h3 className="text-sm font-medium">{t("mySettings.language")}</h3>
              <div className="mt-2" role="group" aria-label={t("mySettings.language")} aria-busy={downloading !== undefined}>
                <SegmentedChoice
                  name="language"
                  options={LANGUAGES.map((option) => ({
                    ...option,
                    label: (
                      <span className="relative">
                        {option.label}
                        {option.value === downloading && (
                          <Loader2 className="absolute top-0.5 left-full ml-2 animate-spin motion-reduce:animate-none" aria-hidden />
                        )}
                      </span>
                    ),
                  }))}
                  value={LANGUAGES.find(({ lang }) => lang === i18n.resolvedLanguage)?.value}
                  onPick={(code) => void pickLanguage(code)}
                />
              </div>
            </div>
            <div>
              <h3 className="text-sm font-medium">{t("mySettings.appearance.label")}</h3>
              <ThemeToggle className="mt-2" />
            </div>
          </SettingsCard>

          <SettingsCard title={t("mySettings.pin")} hint={t("mySettings.pinHint")}>
            <Button type="button" variant="outline" className="self-start" onClick={() => setChangingPin(true)}>
              <KeyRound aria-hidden />
              {label("change-my-pin")}
            </Button>
          </SettingsCard>
        </div>
      </div>

      <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <RoutiqMark className="size-4" />
        <span>
          {t("brand.poweredBy")} · {appVersion()}
        </span>
      </p>

      {changingPin && <ChangeMyPinForm kind="quick-entry" onDismiss={() => setChangingPin(false)} />}
    </PageContainer>
  );
}
