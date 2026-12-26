import { useTranslation } from "react-i18next";
import type { AssetWarrantyRead } from "@routiq/contracts";
import { RecordFileRow } from "@/components/record-file-row.js";
import { formatDate, notRecorded } from "@/lib/format.js";
import type { RecordViewProps } from "../../modules/manifest.js";
import { useVehicle } from "../../vehicle/context.js";
import { isDisposed } from "../../vehicle/details/model.js";
import type { RecordSteps } from "../../vehicle/flow.js";
import { DetailHeader, DetailSection, FactList, Note } from "../../vehicle/parts.js";
import { PanelFooter, PanelLoading, PanelMissing, useFormHost } from "../../vehicle/panel/shared.js";
import { canViewWarranties } from "../permissions.js";
import { EndWarrantyForm } from "./EndWarrantyForm.js";
import { earlierWarranties, warrantyCover } from "./model.js";
import { useAssetWarranties } from "./useAssetWarranties.js";
import { WarrantyForm } from "./WarrantyForm.js";
import { WarrantyStatusBadge } from "./WarrantyStatusBadge.js";

/** One warranty in the vehicle's side panel, drawn through the Assets manifest's `recordViews`. */
export function WarrantyRecord({ id, form }: RecordViewProps) {
  const { me } = useVehicle();
  if (!canViewWarranties(me.role, me.enabledModules)) return <PanelMissing />;
  return <WarrantyRecordBody id={id} form={form} />;
}

function WarrantyRecordBody({ id, form }: RecordViewProps) {
  const { t } = useTranslation();
  const { asset, can, panel, pinnedLabel } = useVehicle();
  const query = useAssetWarranties(asset.id);
  const host = useFormHost(t("assets.warranties.one"));

  if (query.isPending) return <PanelLoading />;
  if (query.isError) return <PanelMissing onRetry={() => void query.refetch()} />;
  const all = query.data.warranties;
  const warranty = all.find((candidate) => candidate.id === id);
  if (warranty === undefined) return <PanelMissing />;

  const common = {
    pinnedAssetId: asset.id,
    pinnedAssetLabel: pinnedLabel,
    back: host.back,
    onDone: host.onDone,
    onDismiss: host.onDismiss,
  };
  if (form?.key === "correct-warranty") return <WarrantyForm {...common} corrects={warranty} />;
  if (form?.key === "end-warranty") return <EndWarrantyForm {...common} warranty={warranty} />;

  const record = { kind: "warranty", id } as const;
  const open = warranty.state !== null && warranty.state !== "ENDED";
  const steps: RecordSteps = {
    primary: { kind: "none" },
    offered:
      open && can("add-warranty") && !isDisposed(asset.lifecycleStatus)
        ? [
            { step: { key: "correct-warranty", record } },
            // Past its last day or its km there is nothing left to stop.
            ...(warranty.state === "EXPIRED" || warranty.state === "KM_PASSED" ? [] : [{ step: { key: "end-warranty", record } } as const]),
          ]
        : [],
  };

  return (
    <>
      <DetailHeader
        eyebrow={t("assets.warranties.one")}
        title={warranty.supplier.name}
        meta={<WarrantyStatusBadge state={warranty.state} />}
      />
      <WarrantyTerms warranty={warranty} all={all} />
      <PanelFooter steps={steps} onStep={panel.openStep} />
    </>
  );
}

function WarrantyTerms({ warranty, all }: { warranty: AssetWarrantyRead; all: readonly AssetWarrantyRead[] }) {
  const { t, i18n } = useTranslation();
  const { asset, panel } = useVehicle();
  const locale = i18n.language;
  const earlier = earlierWarranties(warranty, all);
  const ended = warranty.state === "ENDED";

  return (
    <div className="space-y-6 p-4">
      {warranty.state === null && <Note>{t("assets.warranties.replacedNote")}</Note>}
      {warranty.kmUnknown && <Note tone="warning">{t("assets.warranties.kmUnknown")}</Note>}
      {warranty.state === "KM_PASSED" && warranty.kmLimit !== null && (
        <Note tone="warning">{t("assets.warranties.kmPassed", { km: warranty.kmLimit })}</Note>
      )}
      <FactList
        rows={[
          ...(ended ? [[t("assets.warranties.endedDate"), formatDate(warranty.createdAt, locale)] as const] : []),
          [t("assets.warranties.startDate"), formatDate(warranty.startDate, locale)],
          [t(ended ? "assets.warranties.plannedEnd" : "assets.warranties.endDate"), formatDate(warranty.endDate, locale)],
          [
            t("assets.warranties.kmLimit"),
            warranty.kmLimit === null
              ? t("assets.warranties.noKmLimit")
              : t("assets.warranties.km", { km: warranty.kmLimit }),
          ],
          [t("assets.warranties.note"), warranty.note ?? notRecorded()],
          ...(warranty.endReason === null
            ? []
            : [[t("assets.warranties.endReason"), warranty.endReason] as const]),
        ]}
      />
      <DetailSection title={t("assets.warranties.files")}>
        {warranty.artifacts.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("assets.warranties.noFiles")}</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {warranty.artifacts.map((file, index) => (
              <RecordFileRow
                key={file.artifactId}
                name={file.originalFileName ?? t("vehicle.documents.fileNumber", { number: index + 1 })}
                mimeType={file.mimeType}
                downloadPath={`/v1/assets/${asset.id}/warranties/${warranty.id}/artifacts/${file.artifactId}/download-url`}
              />
            ))}
          </ul>
        )}
      </DetailSection>
      {earlier.length > 0 && (
        <DetailSection title={t("vehicle.documents.earlierVersions")}>
          <ul className="divide-y rounded-lg border">
            {earlier.map((version) => (
              <li key={version.id}>
                <button
                  type="button"
                  onClick={() => panel.openRecord({ kind: "warranty", id: version.id })}
                  className="block min-h-11 w-full px-3 py-2.5 text-left text-sm hover:bg-muted/50 desktop:min-h-0"
                >
                  <span className="block truncate">{version.supplier.name}</span>
                  <span className="block text-xs text-muted-foreground">{warrantyCover(t, locale, version)}</span>
                </button>
              </li>
            ))}
          </ul>
        </DetailSection>
      )}
    </div>
  );
}
