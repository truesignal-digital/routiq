import type { Role } from "@routiq/contracts";

/**
 * role-config: who may add a supplier (`register-supplier`, ADR-0016). Every
 * role that records an expense or a work-order cost, so the picker can create
 * one without leaving the form: all six team roles. The server decides.
 */
export function canRegisterSuppliers(role: Role | undefined): boolean {
  return role !== undefined;
}

const SUPPLIER_EDITORS: readonly Role[] = ["DIRECTOR", "ADMIN", "FINANCE"];

/** role-config: renaming, re-kinding and deactivating (`update-supplier`): Direction, Administrateur, Finance. */
export function canEditSuppliers(role: Role | undefined): boolean {
  return role !== undefined && SUPPLIER_EDITORS.includes(role);
}

/**
 * role-config: the Suppliers row in the sidebar. Every role may read the list
 * (the pickers do), but a driver meets suppliers only in the fuel and expense
 * forms, so the row stays off a driver's short menu; a direct link still opens.
 */
export function showsSuppliersRow(role: Role): boolean {
  return role !== "DRIVER";
}
