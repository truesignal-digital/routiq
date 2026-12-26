import { useState } from "react";
import { CircleCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WorkOrderListItem } from "@routiq/contracts";
import { FormDialogHeader, FormHostStep } from "@/components/command-form.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page.js";
import { Button } from "@/components/ui/button";
import { recordNumberText } from "@/lib/record-number.js";
import { ActionRow, ActionRows } from "../action/ActionRow.js";
import { useCommandLabel } from "../commands/labels.js";
import type { ActionFormProps } from "../modules/manifest.js";
import { CreateWorkOrderForm } from "./CreateWorkOrderForm.js";
import { CompleteWorkOrderForm } from "./MaintenanceDialogs.js";
import { useWorkOrders } from "./useMaintenance.js";

/**
 * "I finished a repair": which one, then its completion form in the same
 * dialog. A repair nobody planned has no order to finish, so it starts one.
 */
export function FinishRepair({ surface, onDone, onDismiss }: ActionFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const [picked, setPicked] = useState<WorkOrderListItem>();
  const [unplanned, setUnplanned] = useState(false);
  const orders = useWorkOrders({ status: "APPROVED" });
  const backToList = (leave: () => void) => ({ label: t("action.repairs.back"), onBack: leave });

  if (picked !== undefined) {
    return (
      <FormHostStep back={backToList(() => setPicked(undefined))}>
        <CompleteWorkOrderForm
          surface={surface}
          workOrder={{ ...picked, assetId: picked.asset.id, issueId: picked.issue?.id ?? null }}
          onDone={onDone}
          onDismiss={onDismiss}
        />
      </FormHostStep>
    );
  }

  if (unplanned) {
    return (
      <FormHostStep back={backToList(() => setUnplanned(false))}>
        <CreateWorkOrderForm surface={surface} onDone={onDone} onDismiss={onDismiss} />
      </FormHostStep>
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
            <EmptyState
              icon={<CircleCheck />}
              message={t("action.repairs.none")}
              action={{ label: label("create-work-order"), onClick: () => setUnplanned(true) }}
            />
          </div>
        ) : (
          <ActionRows label={t("action.repairs.title")} className="py-1">
            {items.map((order) => (
              <ActionRow key={order.id} onChoose={() => setPicked(order)}>
                <span className="block font-medium">{order.description}</span>
                <span className="block text-sm text-muted-foreground">
                  {[order.asset.assetCode, order.asset.registrationNumber, recordNumberText(t, "work_order", order.number)]
                    .filter((part) => part !== null)
                    .join(" · ")}
                </span>
              </ActionRow>
            ))}
            {!orders.hasNextPage && (
              <ActionRow onChoose={() => setUnplanned(true)}>
                <span className="block font-medium">{t("action.repairs.notListed")}</span>
                <span className="block text-sm text-muted-foreground">{t("action.repairs.notListedHint")}</span>
              </ActionRow>
            )}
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
