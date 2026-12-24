import { useMoneyRefresh } from "../lib/useMoneyRefresh.js";
import type { ActionFormProps } from "../modules/manifest.js";
import { RecordEntryForm, type EntryDirection } from "./RecordEntryForm.js";

export function RecordExpenseFromAction(props: ActionFormProps) {
  return <RecordFromAction direction="EXPENSE" {...props} />;
}

export function RecordRevenueFromAction(props: ActionFormProps) {
  return <RecordFromAction direction="REVENUE" {...props} />;
}

/** The sentence chosen in Action already said which way the money went, so the form does not ask again. */
function RecordFromAction({ direction, surface, onDone, onDismiss }: ActionFormProps & { direction: EntryDirection }) {
  const refreshMoney = useMoneyRefresh();
  return (
    <RecordEntryForm
      surface={surface}
      initialDirection={direction}
      lockDirection
      onRecorded={() => {
        void refreshMoney();
        onDone();
        onDismiss();
      }}
      onDismiss={onDismiss}
    />
  );
}
