import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { chooseLanguage, type AppLanguage } from "@/i18n/language";
import { cn } from "@/lib/utils";

const LANGUAGES: readonly { value: AppLanguage; short: string; name: string }[] = [
  { value: "fr-CM", short: "language.frShort", name: "language.fr" },
  { value: "en", short: "language.enShort", name: "language.en" },
];

export function LanguageSwitch() {
  const { t, i18n } = useTranslation();
  return (
    <div role="group" aria-label={t("language.label")} className="flex">
      {LANGUAGES.map(({ value, short, name }) => {
        const selected = i18n.language === value;
        return (
          <Button
            key={value}
            type="button"
            variant="ghost"
            size="icon"
            aria-pressed={selected}
            aria-label={t(name)}
            className={cn("text-muted-foreground", selected && "font-semibold text-foreground underline underline-offset-4")}
            onClick={() => void chooseLanguage(i18n, value)}
          >
            {t(short)}
          </Button>
        );
      })}
    </div>
  );
}
