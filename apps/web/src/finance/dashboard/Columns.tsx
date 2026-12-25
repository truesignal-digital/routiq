import { Children, useEffect, useState, type ReactNode } from "react";

const WIDE = "(min-width: 1024px)";

/**
 * Read on a change only, never on a redraw: the browser reports a passing
 * width while it resizes, and dealing the blocks out again closes the window
 * one of them has open.
 */
function useIsWide(): boolean {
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

/**
 * Blocks in the order a phone reads them. A computer deals them out left,
 * right, left, right into two columns of their own height, so a short block
 * never leaves a hole above the next one. The two layouts are two trees
 * because the reading order differs: CSS alone would move the blocks for the
 * eye and leave a keyboard or a screen reader on the other order.
 */
export function Columns({ children }: { children: ReactNode }) {
  const wide = useIsWide();
  const blocks = Children.toArray(children);
  if (!wide) return <div className="flex flex-col gap-5">{blocks}</div>;
  return (
    <div data-slot="columns" className="grid grid-cols-2 items-start gap-5">
      {[0, 1].map((side) => (
        <div key={side} data-slot="column" className="flex min-w-0 flex-col gap-5">
          {blocks.filter((_, index) => index % 2 === side)}
        </div>
      ))}
    </div>
  );
}
