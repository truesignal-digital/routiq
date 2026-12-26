import {
  DASHBOARD_CARDS,
  DASHBOARD_SIDES,
  type DashboardCard,
  type DashboardSide,
  type FinanceOverviewResponse,
  type ModuleCode,
  type PlacedCard,
  type Role,
} from "@routiq/contracts";
import { showsDashboardOverview, showsFleetCard } from "./cards.js";

/** The cards of a Dashboard in the order a phone reads them; a computer reads each side's from the same list. */
export type DashboardLayout = readonly PlacedCard[];

const CARDS: ReadonlySet<unknown> = new Set(DASHBOARD_CARDS);
const SIDES: ReadonlySet<unknown> = new Set(DASHBOARD_SIDES);

export const isPlaced = (value: unknown): value is PlacedCard =>
  typeof value === "object" && value !== null && "card" in value && "side" in value && CARDS.has(value.card) && SIDES.has(value.side);

const left = (card: DashboardCard): PlacedCard => ({ card, side: "LEFT" });
const right = (card: DashboardCard): PlacedCard => ({ card, side: "RIGHT" });

const STANDARD: DashboardLayout = [
  left("result"),
  right("todo"),
  right("fleet"),
  left("spending"),
  right("trucks"),
  left("months"),
];
/** The branches show only where several have vehicles. */
const DIRECTOR_STANDARD: DashboardLayout = [...STANDARD, right("branches")];
const FINANCE_STANDARD: DashboardLayout = [left("todo"), right("result"), left("latest"), right("spending")];

/** role-config: a director follows the whole company; Finance keeps the books, so what waits comes before the result. */
export function standardLayout(role: Role | undefined): DashboardLayout {
  switch (role) {
    case "DIRECTOR":
      return DIRECTOR_STANDARD;
    case "FINANCE":
      return FINANCE_STANDARD;
    default:
      return STANDARD;
  }
}

export interface CardViewer {
  role: Role | undefined;
  enabledModules: readonly ModuleCode[] | undefined;
  /** Undefined until read: a card it would rule out counts as offered until then. */
  overview: Pick<FinanceOverviewResponse, "topVehicles" | "branches"> | undefined;
}

/**
 * role-config: the cards this person may have. One left out is neither drawn,
 * so its read never starts, nor offered; a stored layout keeps it, for the day
 * the module comes back. The server withholds what a role may not read.
 */
export function offeredCards({ role, enabledModules, overview }: CardViewer): DashboardCard[] {
  if (!showsDashboardOverview(role, enabledModules)) return [];
  const fleet = showsFleetCard(enabledModules);
  return DASHBOARD_CARDS.filter((card) => {
    switch (card) {
      case "trucks":
        return fleet && overview?.topVehicles !== null;
      case "fleet":
        return fleet;
      case "branches":
        return fleet && (overview === undefined || (overview.branches ?? []).filter((branch) => branch.vehicleCount > 0).length > 1);
      default:
        return true;
    }
  });
}

/** The lists the cards stand in on this screen: one on a phone, left and right on a computer. */
export type CardLists = readonly (readonly DashboardCard[])[];

export function listsOf(layout: DashboardLayout, offered: readonly DashboardCard[], wide: boolean): CardLists {
  const shown = layout.filter(({ card }) => offered.includes(card));
  const on = (side: DashboardSide) => shown.filter((placed) => placed.side === side).map(({ card }) => card);
  return wide ? [on("LEFT"), on("RIGHT")] : [shown.map(({ card }) => card)];
}

export function placeIn(lists: CardLists, card: DashboardCard, list: number, index: number): CardLists {
  return lists.map((cards, at) => {
    const others = cards.filter((other) => other !== card);
    return at === list ? [...others.slice(0, index), card, ...others.slice(index)] : others;
  });
}

/**
 * The layout after one card moved to where `lists` now has it. Only that card
 * changes place, so arranging on a phone leaves a computer's sides alone, and
 * the cards this person is not shown keep theirs.
 */
export function layoutAfter(layout: DashboardLayout, card: DashboardCard, lists: CardLists): DashboardLayout {
  const listIndex = lists.findIndex((cards) => cards.includes(card));
  const list = lists[listIndex];
  const from = layout.findIndex((placed) => placed.card === card);
  const before = layout[from];
  if (list === undefined || before === undefined) return layout;
  const side = lists.length === 1 ? before.side : listIndex === 0 ? "LEFT" : "RIGHT";
  const others = layout.filter((placed) => placed.card !== card);
  const indexOf = (neighbour: DashboardCard | undefined) => others.findIndex((placed) => placed.card === neighbour);
  const at = list.indexOf(card);
  const previous = indexOf(list[at - 1]);
  const next = indexOf(list[at + 1]);
  const to = previous !== -1 ? previous + 1 : next !== -1 ? next : from;
  return [...others.slice(0, to), { card, side }, ...others.slice(to)];
}

/** Added last, on the side with fewer cards. */
export function withCard(layout: DashboardLayout, card: DashboardCard, offered: readonly DashboardCard[]): DashboardLayout {
  const [onLeft, onRight] = listsOf(layout, offered, true);
  const side = (onRight?.length ?? 0) < (onLeft?.length ?? 0) ? "RIGHT" : "LEFT";
  return [...layout.filter((placed) => placed.card !== card), { card, side }];
}

export function withoutCard(layout: DashboardLayout, card: DashboardCard): DashboardLayout {
  return layout.filter((placed) => placed.card !== card);
}

export function sameLayout(a: DashboardLayout | null, b: DashboardLayout | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every(({ card, side }, at) => b[at]?.card === card && b[at]?.side === side);
}
