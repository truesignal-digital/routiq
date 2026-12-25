import type { MaintenanceInboxItem, MaintenanceInboxSectionCode } from "@routiq/contracts";
import type { DataTableRowAction } from "@/components/data-table.js";
import { useMeContext } from "@/auth/me.js";
import { viewerOf, type Step } from "@/vehicle/model.js";
import { useStepLabel } from "@/vehicle/parts.js";
import { DESTRUCTIVE_STEPS, STEP_ICONS, oneTapAction } from "@/vehicle/steps.js";
import { inboxDialog, inboxSteps } from "./inbox-steps.js";
import type { MaintenanceDialog } from "./MaintenanceDialogs.js";
import { useTakeIssue } from "../vehicle/useTakeIssue.js";

type RowRecord = Pick<MaintenanceInboxItem, "issue" | "workOrder">;

/** Does a step from a row: at once when it asks nothing, else in its dialog. */
export function useRunStep(onAction: (dialog: MaintenanceDialog) => void) {
  const { take, busy } = useTakeIssue();
  const run = (step: Step, item: RowRecord) => {
    const tap = oneTapAction(step.key);
    const { issue } = item;
    if (tap !== undefined && issue !== null) {
      void take({ id: issue.id, rowVersion: issue.rowVersion, assetId: issue.asset.id }, tap);
    } else onAction(inboxDialog(step, item));
  };
  return { run, busy: busy !== undefined };
}

/** A list row's "…": the inbox's steps, the next one first and what takes something back last. */
export function useRowSteps(onAction: (dialog: MaintenanceDialog) => void) {
  const me = useMeContext();
  const stepLabel = useStepLabel();
  const { run } = useRunStep(onAction);

  return <TData>(record: RowRecord): DataTableRowAction<TData>[] => {
    if (me === undefined) return [];
    const code: MaintenanceInboxSectionCode = record.issue === null ? "UNDER_WAY" : "NEW";
    const { primary, others } = inboxSteps(code, { ...record, next: null, releaseBlocked: false }, viewerOf(me));
    return [...(primary === undefined ? [] : [primary]), ...others]
      .toSorted((a, b) => Number(DESTRUCTIVE_STEPS.has(a.key)) - Number(DESTRUCTIVE_STEPS.has(b.key)))
      .map((step) => ({
        key: step.key,
        label: stepLabel(step),
        icon: STEP_ICONS[step.key],
        destructive: DESTRUCTIVE_STEPS.has(step.key),
        onSelect: () => run(step, record),
      }));
  };
}
