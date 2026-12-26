import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarRange, Lock, LockOpen } from "lucide-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import type { lockPeriodPayload, PeriodRead, reopenPeriodPayload } from "@routiq/contracts";
import { useActiveSession } from "@/auth/store.js";
import { commandClient } from "@/commands/instance.js";
import { createCommandIntent, type CommandIntent } from "@/commands/intent.js";
import { useCommandLabel } from "@/commands/labels.js";
import { ErrorBanner } from "@/components/error-banner.js";
import { EmptyState } from "@/components/page";
import { StatusBadge } from "@/components/status-badge.js";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { validateReopenReason } from "@/finance/model.js";
import { errorMessage } from "@/lib/error-message.js";
import { formatMonth, startOfSentence } from "@/lib/format.js";
import { notifyCommandSuccess } from "@/lib/notify.js";
import { Note } from "@/vehicle/parts.js";

type LockPeriodPayloadType = z.infer<typeof lockPeriodPayload>;
type ReopenPeriodPayloadType = z.infer<typeof reopenPeriodPayload>;
type OpenWork = Pick<PeriodRead, "waitingCount" | "receiptsMissingCount">;

export type PeriodAction = "lock" | "reopen";

/** The month's name as a title or a row's first cell writes it: "Novembre 2026". */
export function monthTitle(month: string, language: string | undefined): string {
  return startOfSentence(formatMonth(month, language), language);
}

/** The tab for a role that may not close months: Money's own header already names the page. */
export function MonthsDenied() {
  const { i18n } = useTranslation();
  return (
    <EmptyState
      className="mt-6"
      icon={<CalendarRange className="size-7" aria-hidden />}
      message={errorMessage(i18n, "ROLE_FORBIDDEN")}
    />
  );
}

export function PeriodStatusBadge({ status }: { status: PeriodRead["status"] }) {
  const { t } = useTranslation();
  return status === "OPEN" ? (
    <StatusBadge tone="info" icon={LockOpen}>
      {t("finance.periods.statusOpen")}
    </StatusBadge>
  ) : (
    <StatusBadge tone="neutral" icon={Lock}>
      {t("finance.periods.closed")}
    </StatusBadge>
  );
}

/** What still waits in an open month, in words; undefined while the server doesn't say. */
export function leftToDo(period: OpenWork, t: TFunction): string[] | undefined {
  const { waitingCount, receiptsMissingCount } = period;
  if (waitingCount === undefined || receiptsMissingCount === undefined) return undefined;
  return [
    ...(waitingCount === 0 ? [] : [t("finance.periods.toApprove", { count: waitingCount })]),
    ...(receiptsMissingCount === 0 ? [] : [t("finance.periods.receiptsMissing", { count: receiptsMissingCount })]),
  ];
}

/** The line under "Open": is it still running, what is left, or can it be closed? */
export function openMonthLine(period: OpenWork, current: boolean, t: TFunction): string {
  const left = leftToDo(period, t);
  if (current) return [t("finance.periods.currentMonth"), ...(left ?? [])].join(" · ");
  if (left === undefined) return "";
  return left.length === 0 ? t("finance.periods.readyToClose") : left.join(" · ");
}

/**
 * Closing and reopening a month, for the list and the month's own page. Both
 * commands version-check the stored row (§5.3), so they carry the version on
 * screen. The current month may have no row yet; its implicit version 0 is
 * ignored by lock-period until a row exists (#571).
 */
export function usePeriodActions(
  periodOf: (month: string) => PeriodRead | undefined,
  currentMonth: string | undefined,
): { open: (month: string, action: PeriodAction) => void; dialog: ReactNode } {
  const { i18n } = useTranslation();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [asked, setAsked] = useState<{ month: string; action: PeriodAction }>();
  const [error, setError] = useState<string>();
  const lockIntent = useRef<CommandIntent<LockPeriodPayloadType> | undefined>(undefined);
  const reopenIntent = useRef<CommandIntent<ReopenPeriodPayloadType> | undefined>(undefined);

  // ADR-0001: the months re-render from the server's answer, never from a locally patched cache.
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "finance", "periods"] });

  type Result = Awaited<ReturnType<CommandIntent<LockPeriodPayloadType>["submit"]>>;
  const finish = async (result: Result, done: "locked" | "reopened") => {
    if (!result.ok) {
      setError(result.code);
      // The version on screen is stale: reload it so a second try sends the fresh one.
      if (result.code === "VERSION_CONFLICT") await refresh();
      return;
    }
    notifyCommandSuccess("finance", done, result.outcome.warnings);
    setAsked(undefined);
    await refresh();
  };

  const lock = async (month: string) => {
    setError(undefined);
    lockIntent.current ??= createCommandIntent<LockPeriodPayloadType>(commandClient, "lock-period", 1);
    const expectedVersion = periodOf(month)?.rowVersion ?? 0;
    await finish(await lockIntent.current.submit({ periodCode: month }, { expectedVersion }), "locked");
  };

  const reopen = async (month: string, reason: string) => {
    setError(undefined);
    reopenIntent.current ??= createCommandIntent<ReopenPeriodPayloadType>(commandClient, "reopen-period", 1);
    const expectedVersion = periodOf(month)?.rowVersion ?? 0;
    await finish(await reopenIntent.current.submit({ periodCode: month, reason }, { expectedVersion }), "reopened");
  };

  return {
    open: (month, action) => {
      setError(undefined);
      setAsked({ month, action });
    },
    dialog: asked !== undefined && (
      <ActionDialog
        action={asked.action}
        month={formatMonth(asked.month, i18n.resolvedLanguage)}
        current={asked.month === currentMonth}
        period={periodOf(asked.month)}
        onLock={() => lock(asked.month)}
        onReopen={(reason) => reopen(asked.month, reason)}
        onCancel={() => setAsked(undefined)}
        error={error}
      />
    ),
  };
}

function ActionDialog({
  action,
  month,
  current,
  period,
  onLock,
  onReopen,
  onCancel,
  error,
}: {
  action: PeriodAction;
  /** The month in words: closing the wrong one stops its entries. */
  month: string;
  /** Locking the current month stops posting; any other month sends late entries to the current one. */
  current: boolean;
  /** Closing shows what the month holds and what it still waits for. */
  period: PeriodRead | undefined;
  onLock: () => Promise<void>;
  onReopen: (reason: string) => Promise<void>;
  onCancel: () => void;
  error: string | undefined;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      if (action === "lock") {
        await onLock();
      } else {
        await onReopen(reason);
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (action === "lock") {
    const left = period === undefined ? [] : (leftToDo(period, t) ?? []);
    return (
      <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
        <AlertDialogContent onBackdropClick={onCancel}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("finance.periods.lockTitle", { month })}</AlertDialogTitle>
            <AlertDialogDescription>
              {[
                ...(period === undefined ? [] : [t("finance.periods.lockCount", { count: period.entryCount })]),
                t(current ? "finance.periods.lockCurrentExplanation" : "finance.periods.lockExplanation", { month }),
                t("finance.periods.lockReopen"),
              ].join(" ")}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {left.length > 0 && (
            <Note tone="warning">{t("finance.periods.lockMissing", { what: left.join(" · ") })}</Note>
          )}

          {error && (
            <ErrorBanner code={error} />
          )}

          <AlertDialogFooter>
            <AlertDialogCancel className="flex-1 sm:flex-none">
              {t("finance.periods.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              className="flex-1 sm:flex-none"
              disabled={submitting}
              onClick={() => void handleSubmit()}
            >
              {submitting
                ? label("lock-period", "submitting")
                : label("lock-period")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("finance.periods.reopenTitle", { month })}</DialogTitle>
          <DialogDescription>{t("finance.periods.reopenExplanation")}</DialogDescription>
        </DialogHeader>

        {error && (
          <ErrorBanner code={error} />
        )}

        <div className="flex flex-col gap-2">
          <Label htmlFor="reason">{t("finance.periods.reasonLabel")}</Label>
          <Textarea
            id="reason"
            placeholder={t("finance.periods.reasonPlaceholder")}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>

        <DialogFooter>
          <DialogClose
            render={
              <Button
                variant="outline"
                className="flex-1 sm:flex-none"
              />
            }
          >
            {t("finance.periods.cancel")}
          </DialogClose>
          <Button
            className="flex-1 sm:flex-none"
            disabled={!validateReopenReason(reason) || submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? label("reopen-period", "submitting")
              : label("reopen-period")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
