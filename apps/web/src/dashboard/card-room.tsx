import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useIsWide } from "@/hooks/use-is-wide.js";
import { useAmbientBranchId } from "@/shell/branch-context.js";
import { recallHeight, recallOtherPeriod, rememberHeight, usePageOwner } from "./page-memory.js";

interface Room {
  /**
   * The card's height the last time it stood here, or about how tall it will
   * be. Kept once it is read while something under it is on the screen, even by
   * a shorter card: that stays where it is, and the next visit has the exact height.
   */
  height: number | undefined;
  measured: (height: number) => void;
}

const RoomContext = createContext<Room | undefined>(undefined);

/**
 * How tall each card is with a month of figures in it, for a period or a
 * device that never showed it. On the high side: a card that is shorter spreads
 * over its room once, a card that is taller pushes the page.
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
  "my-payments": [350, 200],
  "my-trips": [240, 240],
  "my-missing-receipts": [240, 240],
  "stock-open-work": [420, 345],
};

/** Cards that say the same whatever the period. */
const ANY_PERIOD: ReadonlySet<string> = new Set(["todo", "comingUp", "saved-todo", "saved-comingUp", "money-todo", "my-payments", "stock-open-work"]);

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

/** The card without the room kept for it. Read and put back before anything is painted. */
function ownHeight(card: HTMLElement): number {
  const kept = card.style.minHeight;
  card.style.minHeight = "0px";
  const { top, bottom } = card.getBoundingClientRect();
  card.style.minHeight = kept;
  return Math.ceil(bottom - top);
}

/** Less than this under a card is its usual margin, not a hole. */
const HOLE = 8;

/**
 * For the card itself: the height to keep free, and what tells how tall it is
 * once read. A card shorter than its room gives the rest back when all that
 * is under it is below the screen, where nobody sees it move; otherwise it is
 * `spare`, and what the card says spreads over the room instead of leaving a hole.
 */
export function useCardRoom(ready: boolean) {
  const room = useContext(RoomContext);
  const card = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ room: Room; is: "released" | "spare" }>();
  const measured = room?.measured;

  useLayoutEffect(() => {
    const outer = card.current;
    if (!ready || room?.height === undefined || outer === null) return setFit(undefined);
    const own = ownHeight(outer);
    if (own + HOLE >= room.height) return setFit(undefined);
    const below = outer.getBoundingClientRect().top + own >= window.innerHeight;
    setFit({ room, is: below ? "released" : "spare" });
  }, [ready, room]);

  useEffect(() => {
    const [outer, inner] = [card.current, content.current];
    if (!ready || measured === undefined || outer === null || inner === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      // A message in place of the figures is not how tall the figures are.
      if (inner.querySelector("[role='alert']") !== null) return;
      measured(ownHeight(outer));
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [ready, measured]);

  const now = ready && fit?.room === room ? fit?.is : undefined;
  return { card, content, minHeight: now === "released" ? undefined : room?.height, spare: now === "spare" };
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
