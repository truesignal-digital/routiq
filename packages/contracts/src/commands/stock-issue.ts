import { z } from "zod";
import { commandEnvelope } from "../envelope.js";
import { stockQuantity } from "./stock-receipt.js";

/**
 * `issue-stock.v1` (docs/specs/stock.md, #758): parts that left the store to a
 * work order (and its vehicle) or straight to a vehicle. Exactly one of
 * `workOrderId` and `assetId`: a work order names its own vehicle. The parts
 * leave the default store ("Magasin principal") of the vehicle's branch.
 *
 * The server draws the cost at the store's weighted average (`issueStock`),
 * writes an ISSUE movement and the store's balance, and, when the cost is
 * above 0, one allocation entry in Money: +cost on the vehicle (and the work
 * order) in PARTS, −cost on the branch in STOCK_PURCHASE. Issuing more than
 * the balance is saved and flagged NEGATIVE_BALANCE, never refused.
 *
 * The client mints the movement's and the allocation entry's ids, so an
 * offline replay is the same issue. A movement worth 0 writes no entry, and
 * `entryId` is then unused.
 */
export const issueStockPayload = z
  .strictObject({
    movementId: z.uuid(),
    entryId: z.uuid(),
    itemId: z.uuid(),
    quantity: stockQuantity,
    economicDate: z.iso.date(),
    /** An APPROVED work order: the work in progress. Its vehicle is the issue's vehicle. */
    workOrderId: z.uuid().optional(),
    /** A vehicle, without a work order. */
    assetId: z.uuid().optional(),
  })
  .refine((payload) => (payload.workOrderId === undefined) !== (payload.assetId === undefined), {
    message: "name exactly one of workOrderId and assetId",
    path: ["assetId"],
  });

/**
 * `return-stock.v1`: parts of one issue that came back to its store. Capped at
 * the issue's net remaining quantity (what was issued less what already came
 * back); priced cumulative-proportionally against the issue (`returnStock`),
 * so returning the whole issue in any steps gives back exactly its cost. The
 * allocation entry reverses that share: −share on the vehicle (and the work
 * order) in PARTS, +share on the branch in STOCK_PURCHASE.
 */
export const returnStockPayload = z.strictObject({
  movementId: z.uuid(),
  entryId: z.uuid(),
  issueMovementId: z.uuid(),
  quantity: stockQuantity,
  economicDate: z.iso.date(),
});

export const issueStockCommand = z.strictObject({
  name: z.literal("issue-stock"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: issueStockPayload,
});

export const returnStockCommand = z.strictObject({
  name: z.literal("return-stock"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: returnStockPayload,
});

export type IssueStockPayload = z.infer<typeof issueStockPayload>;
export type ReturnStockPayload = z.infer<typeof returnStockPayload>;
export type IssueStockCommand = z.infer<typeof issueStockCommand>;
export type ReturnStockCommand = z.infer<typeof returnStockCommand>;
