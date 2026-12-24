import { useActionHost } from "../action/host.js";
import { useMoneyRefresh } from "../lib/useMoneyRefresh.js";
import { LogFuelForm } from "../vehicle/forms/LogFuelForm.js";
import { RecordEntryForm, type EntryDirection } from "./RecordEntryForm.js";

export function FuelAction() {
  const { close, saved } = useActionHost();
  return <LogFuelForm surface="panel" onDone={saved} onDismiss={close} />;
}

export function ExpenseAction() {
  return <EntryAction direction="EXPENSE" />;
}

export function RevenueAction() {
  return <EntryAction direction="REVENUE" />;
}

function EntryAction({ direction }: { direction: EntryDirection }) {
  const { close } = useActionHost();
  const refreshMoney = useMoneyRefresh();
  return (
    <RecordEntryForm
      surface="panel"
      initialDirection={direction}
      lockDirection
      onRecorded={() => {
        void refreshMoney();
        close();
      }}
      onDismiss={close}
    />
  );
}
