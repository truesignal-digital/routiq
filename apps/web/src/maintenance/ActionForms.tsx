import { useState } from "react";
import { CircleCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WorkOrderListItem } from "@routiq/contracts";
import { FormDialogHeader, FormHostBack } from "@/components/command-form.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page.js";
import { Button } from "@/components/ui/button";
import { recordNumberText } from "@/lib/record-number.js";
import { ActionRow, ActionRows } from "../action/ActionRow.js";
import { useActionHost } from "../action/host.js";
import { CompleteWorkOrderForm, CreateWorkOrderForm } from "./MaintenanceDialogs.js";
import { ReportIssueForm } from "./ReportProblemForm.js";
import { useWorkOrders } from "./useMaintenance.js";

export function ProblemAction() {
  const { close, saved } = useActionHost();
  return <ReportIssueForm surface="panel" onDone={saved} onDismiss={close} />;
}

export function RepairAction() {
  const { close, saved } = useActionHost();
  return <CreateWorkOrderForm surface="panel" onDone={saved} onDismiss={close} />;
}

/** "I finished a repair": which one, then its completion form in the same dialog. */
export function FinishRepairAction() {
  const { t } = useTranslation();
  const { close, saved } = useActionHost();
  const [picked, setPicked] = useState<WorkOrderListItem>();
  const orders = useWorkOrders({ status: "APPROVED" });

  if (picked !== undefined) {
    return (
      <FormHostBack back={{ label: t("action.repairs.back"), onBack: () => setPicked(undefined) }}>
        <CompleteWorkOrderForm
          surface="panel"
          workOrder={{ ...picked, assetId: picked.asset.id, issueId: picked.issue?.id ?? null }}
          onDone={saved}
          onDismiss={close}
        />
      </FormHostBack>
    );
  }

  const items = orders.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      <FormDialogHeader title={t("action.repairs.title")} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {orders.isPending ? (
          <div className="p-4">
            <LoadingState label={t("action.opening")} />
          </div>
        ) : orders.isError ? (
          <div className="p-4">
            <ErrorState
              message={t("action.repairs.failed")}
              retryLabel={t("shell.retry")}
              onRetry={() => void orders.refetch()}
            />
          </div>
        ) : items.length === 0 ? (
          <div className="p-4">
            <EmptyState icon={<CircleCheck />} message={t("action.repairs.none")} />
          </div>
        ) : (
          <ActionRows label={t("action.repairs.title")} className="py-1">
            {items.map((order) => (
              <ActionRow key={order.id} onChoose={() => setPicked(order)}>
                <span className="block font-medium">{order.description}</span>
                <span className="block text-sm text-muted-foreground">
                  {order.asset.registrationNumber ?? order.asset.assetCode} · {recordNumberText(t, "work_order", order.number)}
                </span>
              </ActionRow>
            ))}
          </ActionRows>
        )}
        {orders.hasNextPage && (
          <div className="px-4 pb-4">
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={orders.isFetchingNextPage}
              onClick={() => void orders.fetchNextPage()}
            >
              {t("action.repairs.more")}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
