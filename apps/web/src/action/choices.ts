import {
  ArrowLeftRight,
  Banknote,
  CircleCheck,
  ClipboardCheck,
  FileText,
  Fuel,
  Gauge,
  MapPin,
  Package,
  PackageCheck,
  PackageOpen,
  Receipt,
  Route,
  ShoppingCart,
  TriangleAlert,
  Truck,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { ModuleCode, Role } from "@routiq/contracts";
import { contributes, moduleAction, type ActionOpens } from "../modules/manifest.js";
import type { ActionChoiceKey, ActionGroupKey, ActionKey } from "./keys.js";

/**
 * role-config: the choices each role gets, the most used first. At most seven,
 * so the list never scrolls on a phone. Each one is something the role may
 * send today (`choices.test.ts` holds the list to the permission helpers);
 * the server stays the authority.
 */
export const ACTION_CHOICES: Record<Role, readonly ActionKey[]> = {
  DIRECTOR: ["problem", "expense", "revenue", "trips", "document", "store"],
  ADMIN: ["problem", "fuel", "expense", "revenue", "trips", "document", "store"],
  FINANCE: ["expense", "revenue", "document", "fuel"],
  CASHIER: ["expense", "fuel", "revenue"],
  TECHNICIAN: ["finish-repair", "repair", "problem", "take-items", "store", "reading"],
  DRIVER: ["problem", "leave", "arrive", "fuel", "expense", "reading"],
};

/**
 * role-config: what a group holds for each role, less what already has its own
 * line. The Director does not count: only decides a count. `trip` records one
 * that is already over, start to end.
 */
export const ACTION_GROUPS: Record<ActionGroupKey, Partial<Record<Role, readonly ActionChoiceKey[]>>> = {
  store: {
    DIRECTOR: ["receive-items", "take-items", "order-items", "send-items"],
    ADMIN: ["receive-items", "take-items", "order-items", "send-items", "count-items"],
    TECHNICIAN: ["receive-items", "order-items", "send-items", "count-items"],
  },
  trips: {
    DIRECTOR: ["leave", "arrive", "trip"],
    ADMIN: ["leave", "arrive", "trip"],
  },
};

const ICONS: Record<ActionKey, LucideIcon> = {
  problem: TriangleAlert,
  fuel: Fuel,
  expense: Receipt,
  revenue: Banknote,
  leave: Truck,
  arrive: MapPin,
  trip: Route,
  reading: Gauge,
  repair: Wrench,
  "finish-repair": CircleCheck,
  document: FileText,
  "receive-items": PackageCheck,
  "take-items": PackageOpen,
  "order-items": ShoppingCart,
  "send-items": ArrowLeftRight,
  "count-items": ClipboardCheck,
  // The Stock page's own icon.
  store: Package,
  trips: Route,
};

/** The choices a driver says about themselves: "My truck", "I bought fuel". */
const DRIVER_WORDS: readonly ActionChoiceKey[] = ["problem", "leave", "arrive", "fuel", "expense"];

export interface ActionChoice {
  key: ActionChoiceKey;
  icon: LucideIcon;
  labelKey: string;
  opens: ActionOpens;
}

export interface ActionGroup {
  key: ActionGroupKey;
  icon: LucideIcon;
  labelKey: string;
  choices: readonly ActionChoice[];
}

/** A line of the Action list: a choice, or a group with a list of its own. */
export type ActionEntry = ActionChoice | ActionGroup;

export function isActionGroup(entry: ActionEntry): entry is ActionGroup {
  return "choices" in entry;
}

/** The page a line goes to; undefined when it opens a form or a list. */
export function choicePage(entry: ActionEntry): string | undefined {
  return !isActionGroup(entry) && "to" in entry.opens ? entry.opens.to : undefined;
}

function isGroupKey(key: ActionKey): key is ActionGroupKey {
  return key in ACTION_GROUPS;
}

/** The choices this member gets: their role's, less those whose module, or one it needs, is off. */
export function actionChoices(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): ActionEntry[] {
  if (role === undefined) return [];
  const choices = (keys: readonly ActionChoiceKey[]) => keys.flatMap((key) => choiceOf(key, role, enabledModules));
  return ACTION_CHOICES[role].flatMap((key): ActionEntry[] => {
    if (!isGroupKey(key)) return choices([key]);
    const held = choices(ACTION_GROUPS[key][role] ?? []);
    // One job left needs no list to choose it from.
    return held.length < 2 ? held : [{ key, icon: ICONS[key], labelKey: `action.choices.${key}`, choices: held }];
  });
}

function choiceOf(key: ActionChoiceKey, role: Role, enabledModules: readonly ModuleCode[] | undefined): ActionChoice[] {
  const opens = moduleAction(key);
  if (opens === undefined || !contributes("actions", key, enabledModules)) return [];
  if (opens.needs?.some((code) => !enabledModules?.includes(code))) return [];
  const words = role === "DRIVER" && DRIVER_WORDS.includes(key) ? "driver" : "choices";
  return [{ key, icon: ICONS[key], labelKey: `action.${words}.${key}`, opens }];
}
