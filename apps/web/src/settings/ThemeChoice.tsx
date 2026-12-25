import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import { COMPANY_THEMES, type CompanyTheme } from "@routiq/contracts";
import { ErrorBanner } from "@/components/error-banner";
import { cn } from "@/lib/utils";

const ROWS = ["w-4/5", "w-3/5", "w-2/3"] as const;
const BARS = [
  { height: "h-2/5", colour: "bg-chart-2" },
  { height: "h-3/5", colour: "bg-chart-2" },
  { height: "h-1/2", colour: "bg-chart-2" },
  { height: "h-4/5", colour: "bg-chart-2" },
  { height: "h-full", colour: "bg-chart-3" },
] as const;

/** The app in small, drawn with the theme's own colours: its menu, the page open in it, a button and a chart. */
function ThemePicture({ theme }: { theme: CompanyTheme }) {
  return (
    <span
      data-theme={theme}
      aria-hidden
      className="flex aspect-[8/5] w-full overflow-hidden rounded-md border border-border bg-background"
    >
      <span className="flex w-[34%] shrink-0 flex-col gap-1.5 border-r border-sidebar-border bg-sidebar p-1.5">
        <span className="mb-0.5 h-1.5 w-3/5 rounded-xs bg-sidebar-foreground/80" />
        <span className="flex h-3 items-center rounded-xs bg-sidebar-accent px-1">
          <span className="h-1 w-4/5 rounded-xs bg-sidebar-accent-foreground" />
        </span>
        {ROWS.map((width) => (
          <span key={width} className={cn("mx-1 h-1 rounded-xs bg-sidebar-foreground/35", width)} />
        ))}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5 p-1.5">
        <span className="flex items-center justify-between gap-1">
          <span className="h-1.5 w-2/5 rounded-xs bg-foreground/80" />
          <span className="h-3 w-7 rounded-xs bg-primary" />
        </span>
        <span className="flex min-h-0 flex-1 items-end gap-1 rounded-xs border border-border bg-card p-1.5">
          {BARS.map(({ height, colour }) => (
            <span key={height} className={cn("flex-1 rounded-t-xs", height, colour)} />
          ))}
        </span>
      </span>
    </span>
  );
}

export function useThemeName() {
  const { t } = useTranslation();
  return (theme: CompanyTheme) => t(`settings.theme.names.${theme}`);
}

/** The four themes as pictures of the app, one of them chosen. */
export function ThemeChoice({
  legend,
  value,
  disabled,
  error,
  onChoose,
}: {
  legend: string;
  value: CompanyTheme;
  disabled: boolean;
  error: string | undefined;
  onChoose: (theme: CompanyTheme) => void;
}) {
  const { t } = useTranslation();
  const nameOf = useThemeName();
  const group = useId();
  return (
    <div className="flex w-full flex-col gap-3">
      {error === "VERSION_CONFLICT" && <ErrorBanner message={t("settings.theme.conflict")} />}
      {error !== undefined && error !== "VERSION_CONFLICT" && <ErrorBanner code={error} />}
      <fieldset disabled={disabled} className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <legend className="sr-only">{legend}</legend>
        {COMPANY_THEMES.map((theme) => (
          <label
            key={theme}
            className="relative flex cursor-pointer flex-col gap-2 rounded-lg border border-border p-2 text-sm hover:bg-muted/60 has-checked:border-primary has-checked:ring-1 has-checked:ring-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
          >
            <input
              type="radio"
              name={group}
              value={theme}
              checked={value === theme}
              onChange={() => onChoose(theme)}
              className="peer sr-only"
            />
            <ThemePicture theme={theme} />
            <span className="px-0.5 font-medium">{nameOf(theme)}</span>
            <Check className="absolute right-2.5 bottom-2.5 hidden size-4 text-primary peer-checked:block" aria-hidden />
          </label>
        ))}
      </fieldset>
    </div>
  );
}
