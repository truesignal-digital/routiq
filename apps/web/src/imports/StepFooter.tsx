import type { ReactNode } from "react";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

/** The bar that stays under every import step: what is left on the left, the way on at the right. */
export function StepFooter({ hint, children }: { hint: ReactNode; children: ReactNode }) {
  const isPhone = useIsMobile();
  return (
    <footer
      data-slot="import-footer"
      className={cn(
        "sticky bottom-(--bottom-bar,0px) z-20 -mx-4 mt-6 flex gap-3 border-t border-border bg-background/95 px-4 py-3 backdrop-blur supports-backdrop-filter:bg-background/85 sm:-mx-6 sm:px-6",
        isPhone ? "flex-col items-stretch" : "items-center",
      )}
    >
      <p className="me-auto text-sm text-muted-foreground tabular-nums">{hint}</p>
      <div className={cn("flex shrink-0 gap-2", isPhone && "*:flex-1")}>{children}</div>
    </footer>
  );
}
