import { useActionHost } from "../action/host.js";
import { ReceivePartsForm } from "./ReceivePartsForm.js";

export function ReceiveItemsAction() {
  const { close, saved } = useActionHost();
  return <ReceivePartsForm surface="panel" onDone={saved} onDismiss={close} />;
}
