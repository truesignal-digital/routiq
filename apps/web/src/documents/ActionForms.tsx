import { useActionHost } from "../action/host.js";
import { DocumentForm } from "./DocumentForm.js";

export function DocumentAction() {
  const { close, saved } = useActionHost();
  return <DocumentForm surface="panel" onDone={saved} onDismiss={close} />;
}
