import { useActionHost } from "../action/host.js";
import { ReadingForm } from "./ReadingForm.js";

export function ReadingAction() {
  const { close, saved } = useActionHost();
  return <ReadingForm surface="panel" onDone={saved} onDismiss={close} />;
}
