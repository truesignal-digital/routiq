import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { MoneyTrace } from "./MoneyTrace.js";
import type { MoneyFigure } from "./useMoneyTrace.js";

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-left font-medium underline decoration-foreground/40 underline-offset-4 hover:decoration-foreground";

/**
 * "See how we got this": opens the sum behind a figure. With `children` the
 * whole row opens it (a category, a vehicle), and `name` titles the first
 * level as the row named it. The trace is read through the same gate as the
 * figure, so render this only where the page shows the figure itself.
 */
export function TraceLink({
  figure,
  name,
  month,
  className,
  children,
}: {
  figure: MoneyFigure;
  /** The figure is a month's result: open its details, with what the expenses were for. */
  month?: boolean | undefined;
  name?: string | undefined;
  className?: string | undefined;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-slot="trace-link"
        aria-haspopup="dialog"
        className={cn(
          "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
          children === undefined ? LINK_CLASS : "min-h-11 w-full text-left",
          className,
        )}
        onClick={() => setOpen(true)}
      >
        {children ?? t("trace.link")}
      </button>
      {open && <MoneyTrace figure={figure} name={name} month={month} onClose={() => setOpen(false)} />}
    </>
  );
}
