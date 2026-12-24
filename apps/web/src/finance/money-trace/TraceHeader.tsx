import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";

/** Back, the level's name and its period. A new level takes focus, so a screen reader hears where it is. */
export function TraceHeader({
  title,
  description,
  onBack,
}: {
  title: ReactNode;
  description?: ReactNode;
  onBack: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLHeadingElement>(null);
  const first = onBack === undefined;
  useEffect(() => {
    if (!first) ref.current?.focus();
  }, [first]);
  return (
    <div className="shrink-0 border-b px-4 pt-3 pb-3 pr-12">
      {onBack !== undefined && (
        <button
          type="button"
          onClick={onBack}
          className="-ml-1 flex min-h-11 items-center gap-1.5 rounded-md px-1 text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-4 shrink-0" aria-hidden />
          {t("trace.back")}
        </button>
      )}
      <SheetTitle ref={ref} tabIndex={-1} className="text-lg leading-snug font-semibold break-words outline-none">
        {title}
      </SheetTitle>
      {description !== undefined && <SheetDescription className="mt-0.5">{description}</SheetDescription>}
    </div>
  );
}
