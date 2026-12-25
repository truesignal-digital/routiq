import { Info } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * How a number is worked out, behind an (i). It opens on a tap or a click,
 * never on hover alone: a phone has no hover. The negative margins keep its
 * 44 px target from making the line it sits on taller.
 */
export function InfoButton({ children, className }: { children: ReactNode; className?: string }) {
  const { t } = useTranslation();
  return (
    <Popover>
      <PopoverTrigger
        aria-label={t("common.howCalculated")}
        className={cn(
          "relative z-[1] -my-4 -me-3 ms-auto inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50",
          className,
        )}
      >
        <Info className="size-4" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-3 text-[13px]">
        {children}
      </PopoverContent>
    </Popover>
  );
}
