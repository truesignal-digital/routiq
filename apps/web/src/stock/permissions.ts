import { seesStockValue, type ModuleCode, type Role, type TransferEnd, type TransferOrderDetail } from "@routiq/contracts";
import { contributes } from "@/modules/manifest.js";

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

/**
 * Recording parts already on the shelf at go-live (record-opening-stock; owner
 * decision 2026-12-15): Direction and the Administrateur.
 */
export function canRecordOpeningStock(role: Role | undefined): boolean {
  return role === "DIRECTOR" || role === "ADMIN";
}

/** Taking parts out of the store, and bringing them back (issue-stock, return-stock): the workshop. */
export function canIssueStock(role: Role | undefined): boolean {
  return role === "DIRECTOR" || role === "ADMIN" || role === "TECHNICIAN";
}

/**
 * What a part's movements are worth (docs/specs/stock.md, Proposed 2): the
 * Technicien receives, issues and returns parts by count; unit price and value
 * are for Direction, the Administrateur and Finance. The reads send them to no
 * one else (#834); this only decides which columns to draw.
 */
export function canSeeStockValue(role: Role | undefined): boolean {
  return seesStockValue(role);
}

/** Counting a part (count-stock): the Administrateur and the Technicien (#759). */
export function canCountStock(role: Role | undefined): boolean {
  return role === "ADMIN" || role === "TECHNICIAN";
}

/** The Counts tab (GET /v1/stock/counts): who counts, and Direction, who decides an Administrateur's count. */
export function canReadCounts(role: Role | undefined): boolean {
  return role === "DIRECTOR" || role === "ADMIN" || role === "TECHNICIAN";
}

/**
 * Approving or rejecting one count (approve-stock-count, reject-stock-count;
 * docs/specs/stock.md, Proposed 3): an Administrateur decides, Direction only
 * an Administrateur's count, and the counter never decides their own.
 */
export function canDecideCount(
  me: { role: Role; principalId: string } | undefined,
  count: { countedBy: { principalId: string | null }; countedByRole: Role },
): boolean {
  if (me === undefined || count.countedBy.principalId === me.principalId) return false;
  if (me.role === "ADMIN") return true;
  return me.role === "DIRECTOR" && count.countedByRole === "ADMIN";
}

/**
 * The Purchase orders tab (GET /v1/purchase-orders): the Purchasing module's
 * tab on the Stock page, for whoever orders and decides.
 */
export function canReadPurchaseOrders(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): boolean {
  return (
    contributes("pageTabs", "stock.orders", enabledModules) &&
    (role === "DIRECTOR" || role === "ADMIN" || role === "TECHNICIAN")
  );
}

/** Direction may approve the purchase order they sent themselves (self-approve-purchase-order). */
export function mayApproveOwnOrder(role: Role | undefined): boolean {
  return role === "DIRECTOR";
}

type TransferViewer = { role: Role; principalId: string; branchScope: "ALL" | readonly string[] } | undefined;
type Transfer = Pick<
  TransferOrderDetail,
  "status" | "requester" | "source" | "destination" | "dispatch" | "confirmations"
>;

const moves = (role: Role | undefined) => role === "DIRECTOR" || role === "ADMIN" || role === "TECHNICIAN";
const manages = (role: Role | undefined) => role === "DIRECTOR" || role === "ADMIN";
const holds = (me: NonNullable<TransferViewer>, end: TransferEnd) =>
  me.branchScope === "ALL" || me.branchScope.includes(end.branch.id);
const acted = (me: NonNullable<TransferViewer>, step: { by: { principalId: string | null } } | null) =>
  step?.by.principalId === me.principalId;

/** The Transfer orders tab (GET /v1/transfer-orders). */
export function canReadTransfers(role: Role | undefined): boolean {
  return moves(role);
}

/** Asking for a transfer, from either end (submit-transfer-order). */
export function canAskTransfer(role: Role | undefined): boolean {
  return moves(role);
}

/** Approve or reject: a manager of the source branch, never the requester. */
export function canDecideTransfer(me: TransferViewer, transfer: Transfer): boolean {
  if (me === undefined || transfer.status !== "WAITING_APPROVAL") return false;
  return manages(me.role) && holds(me, transfer.source) && transfer.requester.principalId !== me.principalId;
}

/** Cancel before the dispatch: the requester, or a manager of the source branch. */
export function canCancelTransfer(me: TransferViewer, transfer: Transfer): boolean {
  if (me === undefined || (transfer.status !== "WAITING_APPROVAL" && transfer.status !== "APPROVED")) return false;
  if (manages(me.role) && holds(me, transfer.source)) return true;
  return moves(me.role) && transfer.requester.principalId === me.principalId;
}

/** Recording what the source store loaded (dispatch-transfer). */
export function canDispatchTransfer(me: TransferViewer, transfer: Transfer): boolean {
  return me !== undefined && transfer.status === "APPROVED" && moves(me.role) && holds(me, transfer.source);
}

/** Counting the arrival (confirm-transfer-arrival): the destination, never the dispatcher. */
export function canConfirmTransfer(me: TransferViewer, transfer: Transfer): boolean {
  if (me === undefined || transfer.status !== "IN_TRANSIT" || !moves(me.role)) return false;
  return holds(me, transfer.destination) && !acted(me, transfer.dispatch);
}

/** Settling missing units: a manager of the source branch who neither dispatched nor confirmed. */
export function canSettleTransfer(me: TransferViewer, transfer: Transfer): boolean {
  if (me === undefined || transfer.status !== "IN_TRANSIT" || !manages(me.role) || !holds(me, transfer.source)) return false;
  return !acted(me, transfer.dispatch) && !transfer.confirmations.some((confirmation) => acted(me, confirmation));
}
