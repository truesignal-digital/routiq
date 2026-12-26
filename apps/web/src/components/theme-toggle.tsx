import { Monitor, Moon, Sun } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { SegmentedChoice } from "@/components/segmented-choice";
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

/** The three-option control, for a settings screen. */
export function ThemeToggle({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { mode, setMode } = useTheme();

  return (
    <div role="group" aria-label={t("mySettings.appearance.label")} className={cn(className)}>
      <SegmentedChoice
        name="appearance"
        stacked
        value={mode}
        onPick={setMode}
        options={themeOptions.map(({ mode: value, icon: Icon, labelKey }) => ({
          value,
          label: (
            <>
              <Icon aria-hidden />
              {t(labelKey)}
            </>
          ),
        }))}
      />
    </div>
  );
}
