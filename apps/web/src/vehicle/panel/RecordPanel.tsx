import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import { FormDialog, RecordSheet } from "@/components/command-form.js";
import { contributes, moduleRecordView } from "@/modules/manifest.js";
import { useVehicle, type PanelForm } from "../context.js";
import { recordNumberText } from "@/lib/record-number.js";
import { samePanel, type PanelRef } from "../model.js";
import { usePanelRecordNumber } from "../useVehicle.js";
import { DocumentRecord } from "./DocumentRecord.js";
import { EntryRecord } from "./EntryRecord.js";
import { IssueRecord } from "./IssueRecord.js";
import { NoteRecord } from "./NoteRecord.js";
import { ReadingsRecord } from "./ReadingsRecord.js";
import { PanelLoading, PanelMissing } from "./shared.js";
import { StandaloneForm } from "./StandaloneForm.js";
import { TripRecord } from "./TripRecord.js";
import { WorkOrderRecord } from "./WorkOrderRecord.js";

/**
 * Any record is read in the side panel. A form (a step on that record, or one
 * the vehicle starts) opens in a dialog over it, so the record stays readable
 * while it is filled (ADR-0018).
 */
export function RecordPanel() {
  const { panel } = useVehicle();
  const { current, form } = panel;
  const standalone = form !== undefined && form.record === undefined ? form : undefined;

  return (
    <>
      <RecordSheet open={current !== undefined} onClose={panel.close} closesOnBack={false}>
        <RecordPages />
      </RecordSheet>
      {standalone !== undefined && (
        <FormDialog onClose={panel.close}>
          <StandaloneForm stepKey={standalone.key} />
        </FormDialog>
      )}
    </>
  );
}

/** What the sheet holds: the way back, the record on top, and the form open on it. */
export function RecordPages() {
  const { t } = useTranslation();
  const { panel } = useVehicle();
  const { current, form, previous } = panel;
  const previousNumber = usePanelRecordNumber(previous);
  const recordForm =
    form !== undefined && form.record !== undefined && samePanel(form.record, current) ? form : undefined;
  if (current === undefined) return null;

  return (
    <>
      {previous !== undefined && (
        <button
          type="button"
          onClick={panel.back}
          className="flex items-center gap-1 self-start px-4 pt-3 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" aria-hidden />
          {t("vehicle.panel.backTo", {
            kind: previous.kind,
            ref:
              (previous.kind === "work_order" || previous.kind === "issue") && previousNumber !== undefined
                ? recordNumberText(t, previous.kind, previousNumber)
                : "",
          })}
        </button>
      )}
      <RecordView key={panelKey(current)} record={current} form={undefined} />
      {recordForm !== undefined && (
        <FormDialog
          onClose={panel.closeForm}
          // Repeating cost lines take the Line items width, as they do from Maintenance.
          width={recordForm.key === "complete-work-order" ? "line-items" : "record"}
        >
          <RecordView key={panelKey(current)} record={current} form={recordForm} />
        </FormDialog>
      )}
    </>
  );
}

function panelKey(ref: PanelRef): string {
  return ref.kind === "readings" ? ref.kind : `${ref.kind}:${ref.id}`;
}

function RecordView({ record, form }: { record: PanelRef; form: PanelForm | undefined }) {
  const { viewer } = useVehicle();
  // A record of a module that is off is not there to open, even from a link.
  if (!contributes("recordPanels", record.kind, viewer.enabledModules)) return <PanelMissing />;
  switch (record.kind) {
    case "work_order":
      return <WorkOrderRecord id={record.id} form={form} />;
    case "issue":
      return <IssueRecord id={record.id} form={form} />;
    case "entry":
      return <EntryRecord id={record.id} form={form} />;
    case "trip":
      return <TripRecord id={record.id} form={form} />;
    case "document":
      return <DocumentRecord id={record.id} form={form} />;
    case "note":
      return <NoteRecord id={record.id} form={form} />;
    case "readings":
      return <ReadingsRecord form={form} />;
    default: {
      const ModuleRecord = moduleRecordView(record.kind);
      return ModuleRecord === undefined ? (
        <PanelMissing />
      ) : (
        <Suspense fallback={<PanelLoading />}>
          <ModuleRecord id={record.id} form={form} />
        </Suspense>
      );
    }
  }
}
