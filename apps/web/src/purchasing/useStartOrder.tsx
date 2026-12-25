import { useCallback, useState, type ReactNode } from "react";
import { useMeContext } from "@/auth/me.js";
import { useCurrentBranch } from "@/shell/branch-context.js";
import { canReadPurchaseOrders } from "@/stock/permissions.js";
import type { PartChoice } from "@/stock/PartForms.js";
import { canOrder } from "./permissions.js";
import { PurchaseOrderForm, type PurchaseOrderStart } from "./PurchaseOrderForm.js";

/**
 * Starts a purchase order from a Stock page other than its own tab, with the
 * item already filled in where one is in view. The person stays on that page:
 * the form's confirmation says who decides next. It delivers to the branch in
 * view, else to the only store that holds the item.
 */
export function useStartOrder(): {
  /** role-config: who may ask, and only while Purchasing is on. */
  mayOrder: boolean;
  order: (item?: PartChoice, heldIn?: readonly string[]) => void;
  form: ReactNode;
} {
  const me = useMeContext();
  const [start, setStart] = useState<PurchaseOrderStart | undefined>(undefined);
  const { currentBranch, options } = useCurrentBranch();
  const order = useCallback(
    (item?: PartChoice, heldIn: readonly string[] = []) => {
      const only = heldIn.length === 1 ? options.find(({ id }) => id === heldIn[0]) : undefined;
      setStart({ item, branchCode: (currentBranch ?? only)?.code });
    },
    [currentBranch, options],
  );
  return {
    mayOrder: canOrder(me?.role) && canReadPurchaseOrders(me?.role, me?.enabledModules),
    order,
    form: start === undefined ? null : <PurchaseOrderForm start={start} onDismiss={() => setStart(undefined)} />,
  };
}
