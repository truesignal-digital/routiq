import { Monitor, Moon, Sun } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/hooks/use-theme";
import type { ThemeMode } from "@/lib/theme";
import { cn } from "@/lib/utils";

const themeOptions: ReadonlyArray<{
  mode: ThemeMode;
  icon: LucideIcon;
  labelKey: string;
}> = [
  { mode: "light", icon: Sun, labelKey: "mySettings.appearance.light" },
  { mode: "dark", icon: Moon, labelKey: "mySettings.appearance.dark" },
  { mode: "system", icon: Monitor, labelKey: "mySettings.appearance.system" },
];

/** The full three-option control, for a settings screen. */
export function ThemeToggle({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { mode, setMode } = useTheme();

  return (
    <div
      role="group"
      aria-label={t("mySettings.appearance.label")}
      className={cn("flex flex-wrap gap-2", className)}
    >
      {themeOptions.map((option) => {
        const selected = option.mode === mode;
        const Icon = option.icon;
        return (
          <Button
            key={option.mode}
            type="button"
            variant={selected ? "default" : "outline"}
            aria-pressed={selected}
            onClick={() => setMode(option.mode)}
          >
            <Icon aria-hidden />
            {t(option.labelKey)}
          </Button>
        );
      })}
    </div>
  );
}
