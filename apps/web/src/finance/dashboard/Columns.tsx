import { Children, useSyncExternalStore, type ReactNode } from "react";

const WIDE = "(min-width: 1024px)";

const onWidthChange = (changed: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};

/**
 * Blocks in the order a phone reads them. A computer deals them out left,
 * right, left, right into two columns of their own height, so a short block
 * never leaves a hole above the next one. The two layouts are two trees
 * because the reading order differs: CSS alone would move the blocks for the
 * eye and leave a keyboard or a screen reader on the other order.
 */
export function Columns({ children }: { children: ReactNode }) {
  const wide = useSyncExternalStore(onWidthChange, () => window.matchMedia(WIDE).matches);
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
