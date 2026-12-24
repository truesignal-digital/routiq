import {
  Banknote,
  CircleCheck,
  FileText,
  Fuel,
  Gauge,
  Package,
  PackageOpen,
  Receipt,
  Route,
  ShoppingCart,
  TriangleAlert,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { ModuleCode, Role } from "@routiq/contracts";
import { contributes, moduleAction, type ActionOpens } from "../modules/manifest.js";
import type { ActionChoiceKey } from "./keys.js";

/**
 * role-config: the choices each role gets, the most used first. At most seven,
 * so the list never scrolls on a phone. Each one is something the role may
 * send today (`choices.test.ts` holds the list to the permission helpers);
 * the server stays the authority.
 */
export const ACTION_CHOICES: Record<Role, readonly ActionChoiceKey[]> = {
  DIRECTOR: ["problem", "expense", "revenue", "trip", "document"],
  ADMIN: ["problem", "fuel", "expense", "revenue", "trip", "document", "receive-items"],
  FINANCE: ["expense", "revenue", "document", "fuel"],
  CASHIER: ["expense", "fuel", "revenue"],
  TECHNICIAN: ["finish-repair", "repair", "problem", "take-items", "receive-items", "order-items", "reading"],
  DRIVER: ["problem", "fuel", "expense", "trip", "reading"],
};

const ICONS: Record<ActionChoiceKey, LucideIcon> = {
  problem: TriangleAlert,
  fuel: Fuel,
  expense: Receipt,
  revenue: Banknote,
  trip: Route,
  reading: Gauge,
  repair: Wrench,
  "finish-repair": CircleCheck,
  document: FileText,
  "receive-items": Package,
  "take-items": PackageOpen,
  "order-items": ShoppingCart,
};

/** The choices a driver says about themselves: "My truck", "I bought fuel". */
const DRIVER_WORDS: readonly ActionChoiceKey[] = ["problem", "fuel", "expense", "trip"];

export interface ActionChoice {
  key: ActionChoiceKey;
  icon: LucideIcon;
  labelKey: string;
  opens: ActionOpens;
}

/** The choices this member gets: their role's, less those whose module, or one it needs, is off. */
export function actionChoices(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): ActionChoice[] {
  if (role === undefined) return [];
  return ACTION_CHOICES[role].flatMap((key) => {
    const opens = moduleAction(key);
    if (opens === undefined || !contributes("actions", key, enabledModules)) return [];
    if (opens.needs?.some((code) => !enabledModules?.includes(code))) return [];
    const words = role === "DRIVER" && DRIVER_WORDS.includes(key) ? "driver" : "choices";
    return [{ key, icon: ICONS[key], labelKey: `action.${words}.${key}`, opens }];
  });
}
