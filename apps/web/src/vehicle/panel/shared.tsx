import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Ellipsis, Hourglass, Lock, Paperclip, TriangleAlert } from "lucide-react";
import type { FinancialEntryListItem } from "@routiq/contracts";
import type { CommandFormBack } from "@/components/command-form.js";
import { LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SheetDescription, SheetFooter, SheetTitle } from "@/components/ui/sheet";
import { useVehicle } from "../context.js";
import type { RecordSteps } from "../flow.js";
import type { Lock as LockReason, LockKey, Step, StepKey } from "../model.js";
import { useLockText, useStepLabel } from "../parts.js";
import { DESTRUCTIVE_STEPS, STEP_ICONS } from "../steps.js";

/** What every form opened on a record gets from the panel. */
export function useFormHost(recordLabel: string): {
  back: CommandFormBack;
  onDone: () => void;
  onDismiss: () => void;
} {
  const { panel, refresh } = useVehicle();
  return {
    back: { label: recordLabel, onBack: panel.closeForm },
    onDone: () => void refresh(),
    onDismiss: panel.closeForm,
  };
}

export function PanelLoading() {
  const { t } = useTranslation();
  return (
    <div className="p-4">
      <SheetTitle className="sr-only">{t("vehicle.panel.loading")}</SheetTitle>
      <LoadingState label={t("vehicle.panel.loading")} rows={3} />
    </div>
  );
}

/** Gone, out of scope, or a section this role does not read: one answer for all three. */
export function PanelMissing({ onRetry }: { onRetry?: (() => void) | undefined }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3 p-4 pr-12">
      <SheetTitle>{t("vehicle.panel.notFound")}</SheetTitle>
      <SheetDescription>{t("vehicle.panel.notFoundHint")}</SheetDescription>
      {onRetry && (
        <Button variant="outline" className="desktop:h-9" onClick={onRetry}>
          {t("vehicle.panel.retry")}
        </Button>
      )}
    </div>
  );
}

/** Locks that only say an earlier step is not done yet: naming who takes it says more. */
const EARLIER_STEP: ReadonlySet<LockKey> = new Set<LockKey>([
  "needsAuthorization",
  "needsCompletion",
  "needsSignOff",
  "needsAll",
]);

/** A decision has two answers, so its no stays beside its yes. */
const OTHER_ANSWER: Partial<Record<StepKey, StepKey>> = {
  "approve-work-order": "reject-work-order",
  "approve-completion": "reject-completion",
  "approve-entry": "reject-entry",
};

/** The two steps worth a button, and what waits behind "More actions": the destructive ones last. */
function footerSteps(open: readonly Step[], nextKey: StepKey | null): { shown: Step[]; more: Step[] } {
  const next = open.find((step) => step.key === nextKey);
  const rest = open.filter((step) => step !== next);
  const safe = rest.filter((step) => !DESTRUCTIVE_STEPS.has(step.key));
  const answer = next && rest.find((step) => step.key === OTHER_ANSWER[next.key]);
  const shown = next === undefined ? safe.slice(0, 2) : [next, ...(answer ? [answer] : safe.slice(0, 1))];
  const more = [...safe, ...rest.filter((step) => DESTRUCTIVE_STEPS.has(step.key))].filter((step) => !shown.includes(step));
  return shown.length === 0 && more.length === 1 ? { shown: more, more: [] } : { shown, more };
}

/**
 * The footer holds this record's steps for this role only: the next step solid,
 * one more beside it, the rest behind "More actions". A step it waits for is shown locked with the reason; with
 * nothing to do, a line says who the record is waiting on.
 */
export function PanelFooter({
  steps,
  waiting,
  who,
  onStep,
}: {
  steps: RecordSteps;
  waiting?: string | null | undefined;
  /** The sentence naming who the record waits for, when they are known. */
  who?: string | undefined;
  onStep: (step: Step) => void;
}) {
  const { t } = useTranslation();
  const stepLabel = useStepLabel();
  const lockText = useLockText();
  const open = steps.offered.filter((offered) => offered.lock === undefined).map((o) => o.step);
  const solidKey = steps.primary.kind === "go" ? steps.primary.step.key : null;
  const { shown, more } = footerSteps(open, solidKey);
  const lock =
    steps.primary.kind === "locked"
      ? { step: steps.primary.step, lock: steps.primary.lock }
      : (() => {
          const first = steps.offered.find((offered) => offered.lock !== undefined);
          return first?.lock === undefined ? undefined : { step: first.step, lock: first.lock };
        })();
  const note = lock === undefined && open.length === 0 ? (who ?? waiting ?? null) : null;
  const lockNote = (reason: LockReason) => {
    if (who === undefined) return lockText(reason);
    return EARLIER_STEP.has(reason.key) ? who : `${lockText(reason)} ${who}`;
  };
  if (open.length === 0 && lock === undefined && note === null) return null;

  return (
    <SheetFooter className="sticky bottom-0 z-20 gap-3 border-t bg-popover">
      {note !== null && (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <Hourglass className="mt-0.5 size-4 shrink-0" aria-hidden />
          {note}
        </p>
      )}
      {lock !== undefined && (
        <div className="flex items-center gap-3">
          <Button variant="outline" disabled className="shrink-0 desktop:h-9">
            <Lock aria-hidden />
            {stepLabel(lock.step)}
          </Button>
          <p className="text-xs leading-snug text-muted-foreground">{lockNote(lock.lock)}</p>
        </div>
      )}
      {open.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {shown.map((step) => {
            const Icon = STEP_ICONS[step.key];
            return (
              <Button
                key={step.key}
                variant={
                  DESTRUCTIVE_STEPS.has(step.key) ? "destructive" : step.key === solidKey ? "default" : "outline"
                }
                className="flex-1 sm:flex-none desktop:h-9"
                onClick={() => onStep(step)}
              >
                <Icon aria-hidden />
                {stepLabel(step)}
              </Button>
            );
          })}
          {more.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" className="flex-1 sm:flex-none desktop:h-9" />}>
                <Ellipsis aria-hidden />
                {t("vehicle.panel.moreActions")}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                {more.map((step) => {
                  const Icon = STEP_ICONS[step.key];
                  const destructive = DESTRUCTIVE_STEPS.has(step.key);
                  return (
                    <DropdownMenuItem
                      key={step.key}
                      className="py-1.5"
                      variant={destructive ? "destructive" : "default"}
                      onClick={() => onStep(step)}
                    >
                      <Icon className={destructive ? undefined : "text-muted-foreground"} aria-hidden />
                      {stepLabel(step)}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
    </SheetFooter>
  );
}

/**
 * Four honest states, none of them "verified"; a reversal row carries none, and
 * a cancelled entry no longer asks for its receipt (#473).
 */
export function EvidenceMark({
  entry,
  quiet = false,
}: {
  entry: Pick<FinancialEntryListItem, "evidence" | "reversesEntryId" | "status">;
  /** Rows show only the state that needs someone; the record shows all four. */
  quiet?: boolean;
}): ReactNode {
  const { t } = useTranslation();
  if (entry.reversesEntryId !== null) return null;
  const state = entry.evidence.state;
  if (state === "NOT_SUPPLIED") {
    if (entry.status === "REVERSED") return null;
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-warning-foreground">
        <TriangleAlert className="size-3.5" aria-hidden />
        {t("vehicle.evidence.NOT_SUPPLIED")}
      </span>
    );
  }
  if (quiet) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Paperclip className="size-3.5" aria-hidden />
      {t(`vehicle.evidence.${state}`)}
    </span>
  );
}

