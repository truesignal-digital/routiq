import { ArrowLeftRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { FormDialogHeader } from "@/components/command-form.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page.js";
import type { ActionFormProps } from "../modules/manifest.js";
import { TransferOrderForm } from "./TransferOrderForm.js";
import { useTransferOrders } from "./useTransferOrders.js";

/**
 * "We are sending items to another store": the transfer form, once the
 * company's branches are read. They come with the list of transfers, because
 * the other end is often a branch the member does not hold.
 */
export function TransferFromAction({ surface, onDone, onDismiss }: ActionFormProps) {
  const { t } = useTranslation();
  const transfers = useTransferOrders({});
  const branches = transfers.data?.pages[0]?.companyBranches;

  if (branches !== undefined && branches.length > 1) {
    return <TransferOrderForm branches={branches} surface={surface} onDone={onDone} onDismiss={onDismiss} />;
  }
  return (
    <>
      <FormDialogHeader title={t("action.choices.send-items")} />
      <div className="p-4">
        {branches !== undefined ? (
          <EmptyState icon={<ArrowLeftRight />} message={t("stock.transfers.oneBranch")} />
        ) : transfers.isError ? (
          <ErrorState
            message={t("stock.transfers.branchesFailed")}
            retryLabel={t("shell.retry")}
            onRetry={() => void transfers.refetch()}
          />
        ) : (
          <LoadingState label={t("action.opening")} />
        )}
      </div>
    </>
  );
}
