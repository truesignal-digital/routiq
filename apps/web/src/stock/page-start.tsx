import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

const PageStartSlot = createContext<HTMLElement | null>(null);

/** Wraps the Stock tabs with the place in the page header that holds the tab's one start. */
export const PageStartProvider = PageStartSlot.Provider;

/** Puts a tab's start button in the page header; the tab keeps the form and knows when its list is empty. */
export function PageStart({ children }: { children: ReactNode }) {
  const slot = useContext(PageStartSlot);
  return slot === null ? null : createPortal(children, slot);
}
