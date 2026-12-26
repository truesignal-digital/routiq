import type { ReactNode } from "react";
import { cn } from "@/lib/utils.js";

/** A list whose rows read as one sum: a name, a short line under it, its amount. */
export const MONEY_ROWS = "divide-y [&>li]:py-1";

export function MoneyRow({
  name,
  detail,
  amount,
  loss = false,
  quiet = false,
  total = false,
}: {
  name: ReactNode;
  detail?: ReactNode;
  amount: string;
  loss?: boolean | undefined;
  /** Words in place of an amount. */
  quiet?: boolean;
  /** The line the rows above add up to. */
  total?: boolean;
}) {
  return (
    <span className={cn("flex min-h-11 items-center justify-between gap-4", total && "font-semibold")}>
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{name}</span>
        {detail !== undefined && detail !== "" && (
          <span className="text-xs font-normal text-muted-foreground">{detail}</span>
        )}
      </span>
      <span className={cn("shrink-0 text-right tabular-nums", loss && "text-destructive", quiet && "text-muted-foreground")}>{amount}</span>
    </span>
  );
}
