import { useEffect, useState } from "react";

const WIDE = "(min-width: 1024px)";

/**
 * Read on a change only, never on a redraw: the browser reports a passing
 * width while it resizes, and dealing the blocks out again closes the window
 * one of them has open.
 */
export function useIsWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const query = window.matchMedia(WIDE);
    const read = () => setWide(query.matches);
    query.addEventListener("change", read);
    read();
    return () => query.removeEventListener("change", read);
  }, []);
  return wide;
}
