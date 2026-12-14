import type { Role } from "@routiq/contracts";

// role-config: who has Stock work (docs/specs/stock.md, Proposed 2). The
// server enforces every read and write; these only decide what to offer.

/** The Stock page: Direction, the Administrateur, Finance and the Technicien. */
export const STOCK_PAGE_ROLES: readonly Role[] = ["DIRECTOR", "ADMIN", "FINANCE", "TECHNICIAN"];

/** Creating a part from the picker or the Parts tab (create-inventory-item). */
export function canCreateParts(role: Role | undefined): boolean {
  return role === "DIRECTOR" || role === "ADMIN" || role === "TECHNICIAN";
}

/** Editing or deactivating a part (update-inventory-item). */
export function canEditParts(role: Role | undefined): boolean {
  return role === "DIRECTOR" || role === "ADMIN";
}

/** Reading parts (GET /v1/inventory-items): every role on the Stock page. */
export function canReadStock(role: Role | undefined): boolean {
  return role !== undefined && STOCK_PAGE_ROLES.includes(role);
}

/** Receiving parts into the store (receive-stock): Direction, the Administrateur, the Technicien. */
export function canReceiveStock(role: Role | undefined): boolean {
  return role === "DIRECTOR" || role === "ADMIN" || role === "TECHNICIAN";
}

/** Taking a receipt back (reverse-stock-receipt): Direction and the Administrateur. */
export function canReverseReceipts(role: Role | undefined): boolean {
  return role === "DIRECTOR" || role === "ADMIN";
}

/** Taking parts out of the store, and bringing them back (issue-stock, return-stock): the workshop. */
export function canIssueStock(role: Role | undefined): boolean {
  return role === "DIRECTOR" || role === "ADMIN" || role === "TECHNICIAN";
}

/**
 * What an issue cost (docs/specs/stock.md, Proposed 2): the Technicien issues
 * and returns parts by count; the value is for Direction, the Administrateur
 * and Finance.
 */
export function canSeeStockValue(role: Role | undefined): boolean {
  return role === "DIRECTOR" || role === "ADMIN" || role === "FINANCE";
}
