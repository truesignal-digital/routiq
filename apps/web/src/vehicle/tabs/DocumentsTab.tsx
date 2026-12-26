import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { FileText } from "lucide-react";
import { ErrorState, LoadingState } from "@/components/page";
import { deniedCode, PermissionDenied } from "@/components/permission-denied.js";
import { Card } from "@/components/ui/card";
import { DocumentStatusBadge, documentIconTone } from "@/documents/DocumentStatusBadge.js";
import { daysLeft, expiryState } from "@/documents/model.js";
import { useAssetDocuments } from "@/documents/useDocuments.js";
import { formatDate, localizedLabel } from "@/lib/format.js";
import { cn } from "@/lib/utils";
import { useVehicle } from "../context.js";
import { may } from "../flow.js";
import { RecordRow, RowIcon, RowMenu, Sep, TabAction, TabEmpty, TabHeader } from "../parts.js";
import { earlierVersions } from "../panel/DocumentRecord.js";

export function DocumentsTab() {
  const { t } = useTranslation();
  const { gates } = useVehicle();
  if (!gates.documents) {
    return (
      <PermissionDenied
        title={t("vehicle.tabs.documents")}
        icon={<FileText className="size-7" aria-hidden />}
        code={deniedCode(false)}
      />
    );
  }
  return <DocumentsSection />;
}

/** The vehicle's current documents; renewing keeps every earlier version. */
function DocumentsSection() {
  const { t, i18n } = useTranslation();
  const { asset, viewer, panel } = useVehicle();
  const query = useAssetDocuments(asset.id);
  const locale = i18n.language;
  const all = query.data?.documents ?? [];
  const current = all.filter((doc) => doc.supersededByDocumentId === null);
  const canRenew = may.renewDocuments(viewer);
  const now = new Date();

  return (
    <section>
      <TabHeader
        title={t("vehicle.documents.title")}
        action={current.length > 0 ? <TabAction actionKey="add-document" /> : undefined}
      />
      {query.isPending ? (
        <LoadingState label={t("documents.loading")} />
      ) : query.isError ? (
        <ErrorState
          message={t("documents.loadFailed")}
          retryLabel={t("documents.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : current.length === 0 ? (
        <TabEmpty
          icon={<FileText className="size-6" aria-hidden />}
          message={t("vehicle.documents.empty")}
          actionKey="add-document"
        />
      ) : (
        <Card className="gap-0 py-0">
          <ul className="divide-y">
            {current.map((doc) => {
              const state = expiryState(doc.expiresAt, now);
              const earlier = earlierVersions(doc, all).length;
              const typeLabel = localizedLabel(doc.type, locale);
              const parts = [
                doc.documentNumber !== null && <span className="tabular-nums">{doc.documentNumber}</span>,
                earlier > 0 && <span>{t("vehicle.documents.earlierKept", { count: earlier })}</span>,
                doc.artifactCount === 0 && (
                  <span className="font-medium text-warning-foreground">{t("vehicle.documents.noScan")}</span>
                ),
              ].filter((part) => part !== false);
              return (
                <RecordRow
                  key={doc.id}
                  icon={<RowIcon icon={FileText} tone={documentIconTone(state)} />}
                  title={doc.title === null ? typeLabel : `${typeLabel} · ${doc.title}`}
                  detail={
                    <span className="flex flex-wrap items-center gap-x-1.5">
                      {parts.map((part, index) => (
                        <Fragment key={index}>
                          {index > 0 && <Sep />}
                          {part}
                        </Fragment>
                      ))}
                    </span>
                  }
                  status={
                    // A valid document is the normal case, and "no expiry date" is said beside it.
                    state === "expired" || state === "expiringSoon" ? <DocumentStatusBadge doc={doc} /> : undefined
                  }
                  aside={
                    doc.expiresAt === null ? (
                      <div className="text-muted-foreground">{t("vehicle.documents.noExpiry")}</div>
                    ) : (
                      <>
                        <div className={cn(state === "expired" && "font-medium text-destructive")}>
                          {formatDate(doc.expiresAt, locale)}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {state === "expired"
                            ? t("assets.documents.expiredDays", { days: Math.abs(daysLeft(doc.expiresAt, new Date())) })
                            : t("vehicle.documents.validUntilShort")}
                        </div>
                      </>
                    )
                  }
                  menu={
                    <RowMenu
                      label={typeLabel}
                      steps={
                        canRenew
                          ? [{ step: { key: "renew-document", record: { kind: "document", id: doc.id } } }]
                          : []
                      }
                      onStep={panel.openStep}
                    />
                  }
                  onOpen={() => panel.openRecord({ kind: "document", id: doc.id })}
                />
              );
            })}
          </ul>
        </Card>
      )}
    </section>
  );
}
