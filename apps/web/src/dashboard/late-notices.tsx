import type { ReactNode } from "react";

/** How a notice stands out from the cards it is over. */
export const LATE_NOTICE = "shadow-lg";

/**
 * Where the first page says what it learns after it is drawn: over the end of
 * the page, above the phone's bottom bar, so nothing under a thumb moves. It is
 * the last thing on the page, so the end of the page can still be read above it.
 */
export function LateNotices({ children }: { children: ReactNode }) {
  return (
    <div
      data-slot="late-notices"
      className="sticky bottom-[calc(var(--bottom-bar,0px)+0.5rem)] z-20 flex w-full max-w-xl flex-col gap-2 self-center empty:hidden"
    >
      {children}
    </div>
  );
}
