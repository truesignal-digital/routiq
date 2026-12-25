import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarRange, Lock, Unlock } from "lucide-react";
import { formatDate, formatMonth, startOfSentence } from "@/lib/format.js";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useCommandLabel } from "@/commands/labels.js";
import { z } from "zod";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { PermissionDenied } from "@/components/permission-denied.js";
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
import { useMeContext } from "@/auth/me.js";
import { useActiveSession } from "@/auth/store.js";
import { commandClient } from "@/commands/instance.js";
import { createCommandIntent, type CommandIntent } from "@/commands/intent.js";
import { notifyCommandSuccess } from "@/lib/notify.js";
import { usePeriods } from "@/finance/usePeriods.js";
import {
  mergeImplicitCurrentPeriod,
  validateReopenReason,
} from "@/finance/model.js";
import { canManagePeriods, canReopenPeriod } from "@/finance/permissions.js";
import {
  lockPeriodPayload,
  reopenPeriodPayload,
  type PeriodRead,
} from "@routiq/contracts";
import { ErrorBanner } from "@/components/error-banner.js";
import { Note } from "@/vehicle/parts.js";

type LockPeriodPayloadType = z.infer<typeof lockPeriodPayload>;
type ReopenPeriodPayloadType = z.infer<typeof reopenPeriodPayload>;

type ActionDialogState =
  | { open: false }
  | { open: true; periodCode: string; action: "lock" | "reopen" };

/** What still waits in an open month, in words; undefined while the server doesn't say. */
function leftToDo(period: PeriodRead, t: TFunction): string[] | undefined {
  const { waitingCount, receiptsMissingCount } = period;
  if (waitingCount === undefined || receiptsMissingCount === undefined) return undefined;
  return [
    ...(waitingCount === 0 ? [] : [t("finance.periods.toApprove", { count: waitingCount })]),
    ...(receiptsMissingCount === 0 ? [] : [t("finance.periods.receiptsMissing", { count: receiptsMissingCount })]),
  ];
}

/** The line under "Open": is it still running, what is left, or can it be closed? */
function openMonthLine(period: PeriodRead, current: boolean, t: TFunction): string {
  const left = leftToDo(period, t);
  if (current) return [t("finance.periods.currentMonth"), ...(left ?? [])].join(" · ");
  if (left === undefined) return "";
  return left.length === 0 ? t("finance.periods.readyToClose") : left.join(" · ");
}

export function FinancePeriodsScreen() {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const me = useMeContext();
  const canManage = canManagePeriods(me?.role, me?.enabledModules);
  const canReopen = canReopenPeriod(me?.role, me?.enabledModules);

  const periodsQuery = usePeriods();
  const [actionDialog, setActionDialog] = useState<ActionDialogState>({ open: false });
  const lockIntentRef = useRef<CommandIntent<LockPeriodPayloadType> | undefined>(undefined);
  const reopenIntentRef = useRef<CommandIntent<ReopenPeriodPayloadType> | undefined>(undefined);
  const [actionError, setActionError] = useState<string>();

  const currentPeriod = periodsQuery.data?.currentPeriodCode;
  const periods =
    periodsQuery.data === undefined
      ? []
      : mergeImplicitCurrentPeriod(periodsQuery.data.periods, periodsQuery.data.currentPeriodCode);

  // ADR-0001: the period list re-renders from the server's answer, never from a
  // locally patched cache.
  const invalidatePeriods = () =>
    queryClient.invalidateQueries({
      queryKey: ["ws", session?.workspaceSlug, "finance", "periods"],
    });

  // Both period commands version-check the stored row (§5.3), so they carry
  // the version this screen shows. The current month may have no row yet; its
  // implicit version 0 is ignored by lock-period until a row exists (#571).
  const shownVersion = (periodCode: string) =>
    periods.find((period) => period.periodCode === periodCode)?.rowVersion ?? 0;

  // A conflict means the shown version is stale: reload the months so a
  // second try sends the fresh one.
  const failAction = async (code: string) => {
    setActionError(code);
    if (code === "VERSION_CONFLICT") await invalidatePeriods();
  };

  // Every column sorts. `/v1/finance/periods` is unpaginated — the whole list
  // is in memory — so ordering it client-side reorders all of the data, not a
  // loaded prefix. Newest period first is the default view.
  const closeLabel = label("lock-period");
  const columns = useMemo<DataTableColumn<PeriodRead>[]>(
    () => [
      {
        accessorKey: "periodCode",
        header: t("finance.periods.columns.period"),
        enableSorting: true,
        meta: { phone: "title", label: t("finance.periods.columns.period") },
        cell: ({ row }) => (
          <span className="font-medium">
            {startOfSentence(
              formatMonth(row.original.periodCode, i18n.resolvedLanguage),
              i18n.resolvedLanguage,
            )}
          </span>
        ),
      },
      {
        accessorKey: "status",
        header: t("finance.periods.columns.status"),
        enableSorting: true,
        meta: {
          phone: "meta",
          label: t("finance.periods.columns.status"),
          phoneText: (period) =>
            period.status === "OPEN"
              ? openMonthLine(period, period.periodCode === currentPeriod, t) || t("finance.periods.statusOpen")
              : t("finance.periods.statusLocked", { date: formatDate(period.lockedAt) }),
        },
        cell: ({ row }) => {
          if (row.original.status !== "OPEN") {
            return t("finance.periods.statusLocked", { date: formatDate(row.original.lockedAt) });
          }
          const line = openMonthLine(row.original, row.original.periodCode === currentPeriod, t);
          return (
            <>
              <span className="block">{t("finance.periods.statusOpen")}</span>
              {line !== "" && <span className="block text-xs text-muted-foreground">{line}</span>}
            </>
          );
        },
      },
      {
        accessorKey: "entryCount",
        header: t("finance.periods.columns.entries"),
        enableSorting: true,
        meta: { phone: "hidden", label: t("finance.periods.columns.entries") },
        cell: ({ row }) =>
          t("finance.periods.entryCount", { count: row.original.entryCount }),
      },
      {
        id: "close",
        header: () => <span className="sr-only">{closeLabel}</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { phone: "status", label: closeLabel },
        cell: ({ row }) =>
          canManage && row.original.status === "OPEN" && row.original.periodCode !== currentPeriod ? (
            <Button
              type="button"
              variant="outline"
              size="desktop-sm"
              onClick={() =>
                setActionDialog({ open: true, periodCode: row.original.periodCode, action: "lock" })
              }
            >
              {closeLabel}
            </Button>
          ) : null,
      },
    ],
    [canManage, closeLabel, currentPeriod, i18n.resolvedLanguage, t],
  );

  const rowActions = (period: PeriodRead) => {
    // role-config: locking is the period manager's call, reopening the
    // Director's alone; a role without them sees a read-only ledger.
    if (!canManage) return [];
    if (period.status !== "OPEN" && !canReopen) return [];
    // A month that is over has its button on the row; closing the running one is rare.
    if (period.status === "OPEN" && period.periodCode !== currentPeriod) return [];

    return period.status === "OPEN"
      ? [
          {
            key: "lock",
            label: closeLabel,
            icon: Lock,
            onSelect: () =>
              setActionDialog({
                open: true,
                periodCode: period.periodCode,
                action: "lock" as const,
              }),
          },
        ]
      : [
          {
            key: "reopen",
            label: label("reopen-period"),
            icon: Unlock,
            onSelect: () =>
              setActionDialog({
                open: true,
                periodCode: period.periodCode,
                action: "reopen" as const,
              }),
          },
        ];
  };

  const handleLock = async (periodCode: string) => {
    setActionError(undefined);
    lockIntentRef.current ??= createCommandIntent<LockPeriodPayloadType>(
      commandClient,
      "lock-period",
      1,
    );

    const result = await lockIntentRef.current.submit(
      { periodCode },
      { expectedVersion: shownVersion(periodCode) },
    );

    if (!result.ok) {
      await failAction(result.code);
      return;
    }

    notifyCommandSuccess("finance", "locked", result.outcome.warnings);
    setActionDialog({ open: false });
    await invalidatePeriods();
  };

  const handleReopen = async (periodCode: string, reason: string) => {
    setActionError(undefined);
    reopenIntentRef.current ??= createCommandIntent<ReopenPeriodPayloadType>(
      commandClient,
      "reopen-period",
      1,
    );

    const result = await reopenIntentRef.current.submit(
      { periodCode, reason },
      { expectedVersion: shownVersion(periodCode) },
    );

    if (!result.ok) {
      await failAction(result.code);
      return;
    }

    notifyCommandSuccess("finance", "reopened", result.outcome.warnings);
    setActionDialog({ open: false });
    await invalidatePeriods();
  };

  if (me !== undefined && !canManage) {
    return (
      <PermissionDenied
        title={t("finance.periods.title")}
        icon={<CalendarRange className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }

  return (
    <PageContainer>
      <PageHeader title={t("finance.periods.title")} />

      {periodsQuery.isPending ? (
        <LoadingState className="mt-6" label={t("finance.periods.loading")} />
      ) : periodsQuery.isError ? (
        <ErrorState
          className="mt-6"
          message={t("finance.periods.loadFailed")}
          retryLabel={t("finance.periods.retry")}
          onRetry={() => void periodsQuery.refetch()}
        />
      ) : (
        <div className="mt-6 flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">{t("finance.periods.intro")}</p>
          <DataTable
            columns={columns}
            data={periods}
            getRowId={(period) => period.periodCode}
            defaultSorting={[{ id: "periodCode", desc: true }]}
            // A period has no detail view, so its primary cell is emphasis
            // only — no activation is configured, so the table renders it as
            // plain text rather than a trigger.
            primaryColumn={{ columnId: "periodCode" }}
            rowActions={rowActions}
            // The periods read is unpaginated, so the page count is real.
            pagination={{ defaultPageSize: 10 }}
            emptyState={
              <EmptyState
                icon={<CalendarRange className="size-7" aria-hidden />}
                message={t("finance.periods.empty")}
              />
            }
          />
        </div>
      )}

      {actionDialog.open && (
        <ActionDialog
          action={actionDialog.action}
          month={formatMonth(actionDialog.periodCode, i18n.resolvedLanguage)}
          current={actionDialog.periodCode === currentPeriod}
          period={periods.find((period) => period.periodCode === actionDialog.periodCode)}
          onLock={() => handleLock(actionDialog.periodCode)}
          onReopen={(reason) => handleReopen(actionDialog.periodCode, reason)}
          onCancel={() => setActionDialog({ open: false })}
          error={actionError}
        />
      )}

    </PageContainer>
  );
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
  action: "lock" | "reopen";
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
                t(current ? "finance.periods.lockCurrentExplanation" : "finance.periods.lockExplanation"),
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
              variant="destructive"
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
