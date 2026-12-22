import { z } from "zod";
import { stockQuantity, type TransferMovedLine } from "@routiq/contracts";

export interface CountLimit {
  most: number;
  message: "stock.transfers.count.overApproved" | "stock.transfers.count.overOnHand";
}

const countedLine = z.object({
  lineKey: z.uuid(),
  movementId: z.uuid(),
  quantity: z.union([z.literal(0), stockQuantity]).optional(),
});

/**
 * What somebody counted of each line, leaving one store or reaching the other.
 * A line left empty or at 0 did not move, so it is not sent. `limitOf` is the
 * most a line can count and the message that says why; an arrival has none,
 * because extra units are noted.
 */
export const transferCountValues = (limitOf: (lineKey: string) => CountLimit | undefined = () => undefined) =>
  z
    .object({
      economicDate: z.iso.date(),
      lines: z.array(
        countedLine.superRefine(({ lineKey, quantity = 0 }, context) => {
          const limit = limitOf(lineKey);
          if (limit === undefined || quantity <= limit.most) return;
          context.addIssue({
            code: "custom",
            path: ["quantity"],
            params: { ...limit },
          });
        }),
      ),
    })
    .superRefine(({ lines }, context) => {
      if (movedLines(lines).length > 0) return;
      context.addIssue({
        code: "custom",
        path: ["lines", 0, "quantity"],
        params: { message: "stock.transfers.count.nothing" },
      });
    });
export type TransferCountValues = z.infer<ReturnType<typeof transferCountValues>>;

export function movedLines(lines: TransferCountValues["lines"]): TransferMovedLine[] {
  return lines.flatMap(({ lineKey, movementId, quantity }) =>
    quantity === undefined || quantity === 0 ? [] : [{ lineKey, movementId, quantity }],
  );
}

export function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
