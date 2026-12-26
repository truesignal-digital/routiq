import { DASHBOARD_CARDS, type DashboardCard } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { isPlaced, type DashboardLayout } from "./layout-cards.js";

/**
 * What the first page looked like the last time someone had it on this device:
 * which cards, and how tall each was, so the page takes its final shape before
 * its figures are read. No figure is kept. Two people sign in on the same
 * phone, so each account in each company has its own.
 */
const KEY = "routiq.dashboard.v1";

interface PageMemory {
  /** Null is the standard Dashboard; undefined was never read here. */
  cards?: DashboardLayout | null | undefined;
  /** The cards this person could have: the money read rules some out. */
  offered?: readonly DashboardCard[] | undefined;
  /** By place: screen, period, card. */
  heights: Readonly<Record<string, number>>;
}

const NOTHING: PageMemory = { heights: {} };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isCard = (value: unknown): value is DashboardCard => DASHBOARD_CARDS.some((card) => card === value);

function readOne(value: unknown): PageMemory {
  if (!isRecord(value)) return NOTHING;
  const { cards, offered, heights } = value;
  return {
    cards: cards === null ? null : Array.isArray(cards) ? cards.filter(isPlaced) : undefined,
    offered: Array.isArray(offered) ? offered.filter(isCard) : undefined,
    heights: isRecord(heights)
      ? Object.fromEntries(
          Object.entries(heights).filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0),
        )
      : {},
  };
}

let parsed: { raw: string | null; all: Record<string, unknown> } = { raw: null, all: {} };

function readAll(): Record<string, unknown> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
    if (raw === parsed.raw) return parsed.all;
    const all: unknown = raw === null ? {} : JSON.parse(raw);
    parsed = { raw, all: isRecord(all) ? all : {} };
  } catch {
    parsed = { raw, all: {} };
  }
  return parsed.all;
}

export function recall(owner: string | undefined): PageMemory {
  return owner === undefined ? NOTHING : readOne(readAll()[owner]);
}

export function remember(owner: string | undefined, change: Partial<PageMemory>): void {
  if (owner === undefined) return;
  const before = recall(owner);
  const after = { ...before, ...change };
  if (JSON.stringify(after) === JSON.stringify(before)) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readAll(), [owner]: after }));
  } catch {
    // Storage is full or refused: the next visit starts from the usual heights.
  }
}

/** Whose memory it is: one account in one company. */
export function usePageOwner(): string | undefined {
  const { workspaceSlug, username } = useActiveSession() ?? {};
  return workspaceSlug === undefined || username === undefined ? undefined : `${workspaceSlug}:${username}`;
}

type Screen = "phone" | "wide";

export interface CardPlace {
  screen: Screen;
  /** The period and the branch a card is about: each has its own height. */
  range: string;
  card: string;
}

const keyOf = ({ screen, range, card }: CardPlace) => `${screen}/${range}/${card}`;

export const recallHeight = (owner: string | undefined, place: CardPlace): number | undefined =>
  recall(owner).heights[keyOf(place)];

/** The same card on the same screen, for whichever period or branch was seen last. */
export function recallOtherPeriod(owner: string | undefined, { screen, card }: CardPlace): number | undefined {
  const { heights } = recall(owner);
  const key = Object.keys(heights).findLast((seen) => seen.startsWith(`${screen}/`) && seen.endsWith(`/${card}`));
  return key === undefined ? undefined : heights[key];
}

export function rememberHeight(owner: string | undefined, place: CardPlace, height: number): void {
  const { [keyOf(place)]: _before, ...others } = recall(owner).heights;
  // Last in the list is the last one seen.
  remember(owner, { heights: { ...others, [keyOf(place)]: height } });
}

/** A card this person was only told about: next time its place is kept. */
export function expectCard(owner: string | undefined, card: string, range: string, height: number): void {
  if (wasOnPage(owner, card)) return;
  const at = (screen: Screen) => [keyOf({ screen, range, card }), height];
  remember(owner, { heights: { ...recall(owner).heights, ...Object.fromEntries([at("phone"), at("wide")]) } });
}

export const wasOnPage = (owner: string | undefined, card: string): boolean =>
  Object.keys(recall(owner).heights).some((seen) => seen.endsWith(`/${card}`));

export function forgetCard(owner: string | undefined, card: string): void {
  remember(owner, {
    heights: Object.fromEntries(Object.entries(recall(owner).heights).filter(([seen]) => !seen.endsWith(`/${card}`))),
  });
}
