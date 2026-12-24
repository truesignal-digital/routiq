import { useActionHost } from "../action/host.js";
import { IssuePartsForm } from "./IssuePartsForm.js";
import { ReceivePartsForm } from "./ReceivePartsForm.js";

export function ReceiveItemsAction() {
  const { close, saved } = useActionHost();
  return <ReceivePartsForm surface="panel" onDone={saved} onDismiss={close} />;
}

export function TakeItemsAction() {
  const { close, saved } = useActionHost();
  return <IssuePartsForm surface="panel" onDone={saved} onDismiss={close} />;
}
