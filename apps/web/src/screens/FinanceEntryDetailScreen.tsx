import { useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { FinancialEntryDetail } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { PermissionDenied } from "@/components/permission-denied.js";
import { LatestHistory, RecordHistory } from "@/components/record-history-sheet.js";
import { RecordBody, RecordHeader, RecordTabs, TabCount } from "@/components/record-page.js";
import { RecordNumber } from "@/components/record-number.js";
import { StatusBlock } from "@/components/status-block.js";
import { Button } from "@/components/ui/button";
import { useMeContext } from "@/auth/me.js";
import { AttachEvidenceForm } from "@/finance/AttachEvidenceForm.js";
import {
  EntryLinked,
  EntryMoneyBox,
  EntryOverview,
  EntryReceiptTab,
  payableSettlement,
  useEntryStatus,
  type EntryAbilities,
  type EntryTab,
} from "@/finance/EntryPage.js";
import { EntryStatusBadge } from "@/finance/EntryStatusBadge.js";
import { entryName } from "@/finance/entry-name.js";
import { PaymentForm } from "@/finance/payments/PaymentForm.js";
import { payAction } from "@/finance/payments/words.js";
import { useEntry } from "@/finance/useEntry.js";
import { amountKind, entryAssets, isOwnSubmission } from "@/finance/model.js";
import {
  canApproveEntries,
  canEditPendingEntry,
  canReadFinanceEntries,
  canRecordAgain,
  canRecordRevenue,
  canReverseEntry,
  recordAgainStep,
} from "@/finance/permissions.js";
import { PrintButton } from "@/print/PrintButton.js";
import { RecordEntryForm } from "@/finance/RecordEntryForm.js";
import {
  EntryDecisionButtons,
  RejectEntryForm,
  ReverseEntryForm,
} from "@/finance/EntryDecisionForms.js";
import { formatMoney, localizedLabel } from "@/lib/format.js";
import { isNotFound } from "@/lib/query-retry.js";
import { useMoneyRefresh } from "@/lib/useMoneyRefresh.js";
import { OtherBranchNotice } from "@/shell/BranchScopeNotices.js";
import { entrySteps, mayAddReceipt } from "@/vehicle/flow.js";
import { viewerOf } from "@/vehicle/model.js";
import { entryPapers } from "@/finance/papers.js";

export function FinanceEntryDetailScreen() {
  const { t } = useTranslation();
  const me = useMeContext();
  if (me === undefined) return <LoadingState label={t("finance.entries.loading")} />;
  if (!canReadFinanceEntries(me.role, me.enabledModules)) {
    return <PermissionDenied title={t("finance.entries.detail.title")}
      icon={<FileText className="size-7" aria-hidden />}
      code="ROLE_FORBIDDEN" />;
  }
  return <FinanceEntryDetailContent />;
}

function FinanceEntryDetailContent() {
  const { t, i18n } = useTranslation();
  const { entryId } = useParams({ from: "/app/finance/entries/$entryId" });
  const navigate = useNavigate();
  const me = useMeContext();

  const entryQuery = useEntry(entryId);
  // `?reverse=1` is how the entries list's ⋯ menu hands an operator straight
  // into the dialog instead of duplicating it there.
  const { reverse: openReverse, tab } = useSearch({
    from: "/app/finance/entries/$entryId",
  });
  const [reverseOpen, setReverseOpen] = useState(openReverse === true);
  const [editOpen, setEditOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [recordAgainOpen, setRecordAgainOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);

  const canReverse = canReverseEntry(me?.role, entryQuery.data);
  // role-config: an approver decides while the entry waits, never on their own
  // entry (the maker guard the server also enforces), and never above their
  // approval band, where the Director decides.
  const mayDecideOthers =
    entryQuery.data?.status === "SUBMITTED" &&
    canApproveEntries(me?.role, me?.enabledModules) &&
    !isOwnSubmission(entryQuery.data.recordedBy.principalId ?? "", me?.principalId);
  const canDecide = mayDecideOthers && !entryQuery.data?.directionDecides;
  // Says why Approve and Reject are missing above the band (#542).
  const decidesAboveBand = mayDecideOthers && entryQuery.data?.directionDecides === true;
  // role-config: the author alone, while it waits, and only an entry this
  // single-line form can write back whole.
  const canEdit =
    canEditPendingEntry(entryQuery.data, {
      principalId: me?.principalId,
      role: me?.role,
      enabledModules: me?.enabledModules,
    }) && entryQuery.data?.postings.length === 1;
  // role-config: the receipt is missing and the viewer may attach it (the
  // vehicle panel's rule: drivers and the workshop to their own entries only).
  const canAttach =
    entryQuery.data !== undefined &&
    me !== undefined &&
    entrySteps(entryQuery.data, viewerOf(me)).offered.some((offer) => offer.step.key === "attach-evidence");
  const mayAttach = entryQuery.data !== undefined && me !== undefined && mayAddReceipt(entryQuery.data, viewerOf(me));

  // role-config: whoever recorded a refused entry records it again, until they
  // have; the form writes one line, and only for a role that records its kind.
  const mayRecordAgain =
    entryQuery.data?.status === "REJECTED" &&
    entryQuery.data.rejection?.recordedAgain == null &&
    entryQuery.data.postings.length === 1 &&
    isOwnSubmission(entryQuery.data.recordedBy.principalId ?? "", me?.principalId) &&
    canRecordAgain(me?.role, me?.enabledModules, entryQuery.data) &&
    (entryQuery.data.direction === "EXPENSE" || canRecordRevenue(me?.role, me?.enabledModules));

  /** ADR-0001: server truth after the save or the conflict, never a local patch. */
  const refreshFinance = useMoneyRefresh();

  if (entryQuery.isPending) {
    return (
      <PageContainer>
        <LoadingState label={t("finance.entries.loading")} />
      </PageContainer>
    );
  }
  // Outside the caller's branches is a 404, as for a vehicle: not theirs to see, nothing to retry.
  if (entryQuery.isError && !isNotFound(entryQuery.error)) {
    return (
      <PageContainer>
        <ErrorState
          message={t("finance.entries.loadFailed")}
          retryLabel={t("finance.entries.retry")}
          onRetry={() => void entryQuery.refetch()}
        />
      </PageContainer>
    );
  }
  const entry = entryQuery.data;
  if (entryQuery.isError || entry === undefined) {
    return (
      <PageContainer>
        <EmptyState icon={<FileText className="size-7" aria-hidden />} message={t("finance.entries.detail.notFound")} />
      </PageContainer>
    );
  }

  const payable = payableSettlement(entry);

  return (
    <EntryPage
      entry={entry}
      can={{
        decide: canDecide,
        aboveBand: decidesAboveBand,
        attach: canAttach,
        addReceipt: mayAttach,
        edit: canEdit,
        recordAgain: mayRecordAgain,
      }}
      canReverse={canReverse}
      tab={tab ?? "overview"}
      onTab={(next) =>
        void navigate({
          to: ".",
          search: (previous: Record<string, unknown>) => ({
            ...previous,
            tab: next === "overview" ? undefined : next,
          }),
          // A tab is a view of the same record: Back leaves the record, not the tab.
          replace: true,
        })
      }
      onEdit={() => setEditOpen(true)}
      onReject={() => setRejectOpen(true)}
      onReverse={() => setReverseOpen(true)}
      onAttach={() => setAttachOpen(true)}
      onRecordAgain={() => setRecordAgainOpen(true)}
      onPay={() => setPayOpen(true)}
    >
      {payOpen && payable !== undefined && (
        <PaymentForm
          settlement={payable}
          about={entryName(entry, i18n.language)}
          onDismiss={() => setPayOpen(false)}
        />
      )}

      {canEdit && editOpen && (
        <RecordEntryForm
          surface="dialog"
          editing={entry}
          onRecorded={() => {
            setEditOpen(false);
            void refreshFinance();
          }}
          onDismiss={() => {
            setEditOpen(false);
            void refreshFinance();
          }}
        />
      )}

      {mayAttach && attachOpen && (
        <AttachEvidenceForm
          surface="dialog"
          entry={{ id: entry.id, entryNumber: entry.entryNumber }}
          onDone={() => void refreshFinance()}
          onDismiss={() => setAttachOpen(false)}
        />
      )}

      {canDecide && rejectOpen && (
        <RejectEntryForm surface="dialog" entry={entry} onDismiss={() => setRejectOpen(false)} />
      )}

      {/* Stays mounted once the entry reads Cancelled: a "wrong details"
          cancellation ends on the Record again step. */}
      {reverseOpen && (canReverse || entry.status === "REVERSED") && (
        <ReverseEntryForm
          surface="dialog"
          entry={{ id: entry.id, rowVersion: entry.rowVersion, economicDate: entry.economicDate }}
          onReversed={(reversalEntryId, reasonCode) => {
            if (reasonCode === "WRONG_DETAILS") return;
            setTimeout(() => {
              void navigate({
                to: "/finance/entries/$entryId",
                params: { entryId: reversalEntryId },
              });
            }, 1500);
          }}
          // role-config: a work-order cost is recorded again by the roles that book one (#559).
          {...recordAgainStep(me, entry, {
            recordAgain: () => {
              setReverseOpen(false);
              setRecordAgainOpen(true);
            },
            openWorkOrder: (assetId, workOrderId) =>
              void navigate({
                to: "/assets/$assetId/maintenance",
                params: { assetId },
                search: { panel: `work_order:${workOrderId}` },
              }),
          })}
          onDismiss={() => setReverseOpen(false)}
        />
      )}

      {recordAgainOpen && (
        <RecordEntryForm
          surface="dialog"
          recordAgainFrom={entry}
          onRecorded={(outcome) => {
            setRecordAgainOpen(false);
            void refreshFinance();
            void navigate({
              to: "/finance/entries/$entryId",
              params: { entryId: outcome.recordId },
            });
          }}
          onDismiss={() => setRecordAgainOpen(false)}
        />
      )}
    </EntryPage>
  );
}

/**
 * The money entry as a record page (#662): titled by what the money was for,
 * with its status, its number in the facts, the status block holding the decision it waits for, Overview · Receipt ·
 * History, and the context column with its amount, links and latest history.
 */
function EntryPage({
  entry,
  can,
  canReverse,
  tab,
  onTab,
  onEdit,
  onReject,
  onReverse,
  onAttach,
  onRecordAgain,
  onPay,
  children,
}: {
  entry: FinancialEntryDetail;
  can: EntryAbilities;
  canReverse: boolean;
  tab: EntryTab;
  onTab: (tab: EntryTab) => void;
  onEdit: () => void;
  onReject: () => void;
  onReverse: () => void;
  onAttach: () => void;
  onRecordAgain: () => void;
  onPay: () => void;
  /** The forms and dialogs the page opens. */
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const locale = i18n.language;
  const attachButton = (
    <Button onClick={onAttach}>{label("attach-evidence")}</Button>
  );
  const payable = payableSettlement(entry);
  const status = useEntryStatus(entry, can, {
    decision: (
      <EntryDecisionButtons
        entry={{ id: entry.id, rowVersion: entry.rowVersion }}
        receiptMissing={entry.evidence?.state === "NOT_SUPPLIED" && entry.reversesEntryId === null}
        onReject={onReject}
      />
    ),
    attach: attachButton,
    recordAgain: <Button onClick={onRecordAgain}>{t("finance.entries.reversal.recordAgain")}</Button>,
    pay: payable === undefined ? null : (
      <Button onClick={onPay}>
        {payAction(t, payable.owed.kind, formatMoney(payable.owed.amountMinor, { currency: payable.currency, locale }))}
      </Button>
    ),
  });
  // The status block holds Attach receipt when the missing receipt is the news.
  const attachInHeader = can.attach && status?.action !== attachButton;
  const assets = entryAssets(entry);
  const name = entryName(entry, locale);
  const category = localizedLabel(entry.category, locale);

  return (
    <PageContainer className="pb-28 md:pb-6">
      <RecordHeader
        name={entry.entryNumber}
        title={name}
        status={<EntryStatusBadge status={entry.status} />}
        facts={[
          <RecordNumber key="number">{entry.entryNumber}</RecordNumber>,
          t("finance.entries.detail.amountKind", { kind: amountKind(entry) }),
          name === category ? null : category,
          assets.length === 0 ? null : <span className="tabular-nums">{assets.map((asset) => asset.code).join(", ")}</span>,
          t("finance.entries.detail.recordedBy", { name: entry.recordedBy.displayName ?? t("history.actor.unknown") }),
        ]}
        actions={
          <>
            <PrintButton build={async (context) => (await entryPapers()).entryPaper(entry, context)} />
            {attachInHeader && (
              <Button variant="outline" onClick={onAttach}>
                {label("attach-evidence")}
              </Button>
            )}
            {can.edit && (
              <Button variant="outline" onClick={onEdit}>
                {t("finance.entries.detail.editAction")}
              </Button>
            )}
            {canReverse && (
              <Button variant="destructive" onClick={onReverse}>
                {label("reverse-entry")}
              </Button>
            )}
          </>
        }
      >
        {/* The record stays open: identity is workspace-scoped, so the ambient
            branch is a list lens and never an access boundary. */}
        <OtherBranchNotice branchId={entry.branchId} />
      </RecordHeader>

      {status !== undefined && (
        <div className="mt-4">
          <StatusBlock {...status} />
        </div>
      )}

      <RecordBody
        overview={tab === "overview"}
        tabs={
          <RecordTabs
            label={t("record.tabs.label")}
            overview={{ key: "overview", label: t("record.tabs.overview") }}
            work={[
              {
                key: "receipt",
                label: t("finance.entries.detail.tabs.receipt"),
                marker: <TabCount n={entry.evidenceFiles.length} />,
              },
            ]}
            history={{ key: "history", label: t("record.tabs.history") }}
            active={tab}
            onSelect={onTab}
          />
        }
        lead={<EntryMoneyBox entry={entry} />}
        context={
          <>
            <EntryLinked entry={entry} />
            <LatestHistory entityType="financial_entry" entityId={entry.id} onShowAll={() => onTab("history")} />
          </>
        }
      >
        {tab === "overview" && <EntryOverview entry={entry} can={can} onEdit={onEdit} onAttach={onAttach} />}
        {tab === "receipt" && <EntryReceiptTab entry={entry} onAttach={can.addReceipt ? onAttach : undefined} />}
        {tab === "history" && <RecordHistory entityType="financial_entry" entityId={entry.id} />}
      </RecordBody>

      {children}
    </PageContainer>
  );
}
