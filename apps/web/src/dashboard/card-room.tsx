import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useIsWide } from "@/hooks/use-is-wide.js";
import { useAmbientBranchId } from "@/shell/branch-context.js";
import { recallHeight, recallOtherPeriod, rememberHeight, usePageOwner } from "./page-memory.js";

interface Room {
  /**
   * The card's height the last time it stood here, or about how tall it will
   * be. Kept once it is read, even by a shorter card: what is under it stays
   * where it is, and the next visit has the exact height.
   */
  height: number | undefined;
  measured: (height: number) => void;
}

const RoomContext = createContext<Room | undefined>(undefined);

/**
 * How tall each card is with a month of figures in it, for a period or a
 * device that never showed it. On the high side: a card that is shorter leaves
 * some room under it once, a card that is taller pushes the page.
 */
const USUAL: Readonly<Record<string, readonly [phone: number, wide: number]>> = {
  result: [320, 300],
  todo: [500, 510],
  spending: [400, 400],
  trucks: [240, 240],
  months: [325, 325],
  latest: [345, 345],
  why: [240, 240],
  branches: [240, 240],
  comingUp: [240, 240],
  fleet: [260, 245],
  "my-payments": [240, 200],
  "my-trips": [240, 240],
  "my-missing-receipts": [240, 240],
};

/** Cards that say the same whatever the period. */
const ANY_PERIOD: ReadonlySet<string> = new Set(["todo", "comingUp", "saved-todo", "saved-comingUp", "money-todo", "my-payments"]);

/** A saved dashboard and Money › Overview have the same blocks. */
const usualHeight = (card: string, wide: boolean) => USUAL[card.replace(/^(saved|money)-/, "")]?.[wide ? 1 : 0];

const atLeast = (seen: number | undefined, usual: number | undefined) =>
  seen === undefined || usual === undefined ? (seen ?? usual) : Math.max(seen, usual);

export const roomRange = (range: string | undefined, branchId: string | undefined) => `${range ?? "month"}@${branchId ?? "all"}`;

/** Gives the card in it the room it needs before it is read. */
export function CardRoom({ card, range, children }: { card: string; range?: string | undefined; children: ReactNode }) {
  const owner = usePageOwner();
  const wide = useIsWide();
  const over = roomRange(ANY_PERIOD.has(card) ? undefined : range, useAmbientBranchId());
  const room = useMemo<Room>(() => {
    const place = { screen: wide ? "wide" : "phone", range: over, card } as const;
    return {
      height: recallHeight(owner, place) ?? atLeast(recallOtherPeriod(owner, place), usualHeight(card, wide)),
      measured: (height) => rememberHeight(owner, place, height),
    };
  }, [owner, wide, over, card]);
  return <RoomContext value={room}>{children}</RoomContext>;
}

/** For the card itself: the height to keep free, and what tells how tall it is once read. */
export function useCardRoom(ready: boolean) {
  const room = useContext(RoomContext);
  const card = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const measured = room?.measured;

  useEffect(() => {
    const [outer, inner] = [card.current, content.current];
    if (!ready || measured === undefined || outer === null || inner === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      // A message in place of the figures is not how tall the figures are.
      if (inner.querySelector("[role='alert']") !== null) return;
      const below = Number.parseFloat(getComputedStyle(outer).paddingBottom);
      measured(Math.ceil(inner.getBoundingClientRect().bottom - outer.getBoundingClientRect().top + (below || 0)));
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [ready, measured]);

  return { card, content, minHeight: room?.height };
}

/** What stands in a card's place when there is no card to draw. */
export function RoomFor({ children }: { children: ReactNode }) {
  const room = useContext(RoomContext);
  return (
    <div className="grid" style={{ minHeight: room?.height }}>
      {children}
    </div>
  );
}
