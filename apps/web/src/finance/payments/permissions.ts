import {
  CASH_DESK_PAYMENT_METHODS,
  PAYMENT_METHODS,
  type ModuleCode,
  type PaymentMethod,
  type Role,
} from "@routiq/contracts";
import { canReadFinanceEntries } from "../permissions.js";

/**
 * role-config: Money's list of what is owed. A technician reads what concerns
 * them on the repair itself; Money is not their page.
 */
export function canReadOwedList(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): boolean {
  return canReadFinanceEntries(role, enabledModules) && role !== "DRIVER";
}

/**
 * role-config: who reads their own balance with the cash desk on their first
 * page: the server answers a technician with their own rows and nobody else's.
 */
export function readsOwnBalance(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): boolean {
  return role === "TECHNICIAN" && (enabledModules?.includes("FINANCE") ?? false);
}

/** role-config: who may say that somebody else paid; a technician answers for themselves. */
export function canNamePayer(role: Role | undefined): boolean {
  return role === "DIRECTOR" || role === "ADMIN";
}

/** role-config: the cash desk never pays from the bank (`PAYMENT_METHOD_NOT_ALLOWED`). */
export function paymentMethodsFor(role: Role | undefined): readonly PaymentMethod[] {
  return role === "CASHIER" ? CASH_DESK_PAYMENT_METHODS : PAYMENT_METHODS;
}
