import { useCallback, useState, type ReactNode } from "react";
import { useMeContext } from "@/auth/me.js";
import { canReadPurchaseOrders } from "@/stock/permissions.js";
import { canOrder } from "./permissions.js";
import { PurchaseOrderForm, type PurchaseOrderStart } from "./PurchaseOrderForm.js";

/**
 * Starts a purchase order from a Stock page other than its own tab, with the
 * item already filled in where one is in view. The person stays on that page:
 * the form's confirmation says who decides next.
 */
export function useStartOrder(): {
  /** role-config: who may ask, and only while Purchasing is on. */
  mayOrder: boolean;
  order: (start?: PurchaseOrderStart) => void;
  form: ReactNode;
} {
  const me = useMeContext();
  const [start, setStart] = useState<PurchaseOrderStart | undefined>(undefined);
  const order = useCallback((from: PurchaseOrderStart = {}) => setStart(from), []);
  return {
    mayOrder: canOrder(me?.role) && canReadPurchaseOrders(me?.role, me?.enabledModules),
    order,
    form: start === undefined ? null : <PurchaseOrderForm start={start} onDismiss={() => setStart(undefined)} />,
  };
}
