import { useActionHost } from "../action/host.js";
import { PurchaseOrderForm } from "./PurchaseOrderForm.js";

export function OrderItemsAction() {
  const { close, saved } = useActionHost();
  return <PurchaseOrderForm surface="panel" onDone={saved} onDismiss={close} />;
}
