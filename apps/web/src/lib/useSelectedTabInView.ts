import { useEffect, type RefObject } from "react";

/**
 * Keeps the selected tab's whole label visible in a tab bar that scrolls
 * sideways, without moving the page. A count or the web font arriving later
 * widens the tabs after the first scroll, so a change of size brings it back
 * in; the reader's own scrolling changes no size and is left alone.
 */
export function useSelectedTabInView(bar: RefObject<HTMLElement | null>, selection: string) {
  useEffect(() => {
    const box = bar.current;
    if (box === null) return;
    const bringIn = () => {
      const open = box.querySelector<HTMLElement>('[aria-selected="true"]');
      if (open === null) return;
      const { left, width } = open.getBoundingClientRect();
      const around = box.getBoundingClientRect();
      box.scrollLeft += left - around.left - (around.width - width) / 2;
    };
    bringIn();
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(bringIn);
    sizes.observe(box);
    for (const tab of box.querySelectorAll('[role="tab"]')) sizes.observe(tab);
    return () => sizes.disconnect();
  }, [bar, selection]);
}
