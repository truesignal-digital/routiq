import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { WARRANTY_KM_MAX, type AssetWarrantyRead, type RecordWarrantyPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import type { CommandFormBack } from "@/components/command-form.js";
import { DateField } from "@/components/form/date-fields.js";
import { FileField, QuantityField, TextField } from "@/components/form/fields.js";
import { FormLayout, FormPair } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useActiveSession } from "../../auth/store.js";
import { commandClient, type CommandClient } from "../../commands/instance.js";
import { createCommandIntent } from "../../commands/intent.js";
import { SupplierField } from "../../suppliers/SupplierField.js";
import { PinnedAssetField } from "../PinnedAssetField.js";
import { assetWarrantiesQueryOptions } from "./useAssetWarranties.js";

const INFORMATIVE_CODES = ["ASSET_NOT_OPERATIONAL", "WARRANTY_NOT_CURRENT"] as const;

const warrantyValues = z
  .object({
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    supplierId: z.uuid(),
    kmLimit: z.number().int().positive().max(WARRANTY_KM_MAX).optional(),
    files: z.array(z.uuid()),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .refine((values) => values.startDate <= values.endDate, {
    path: ["endDate"],
    params: { message: "assets.warranties.endBeforeStart" },
  });
type WarrantyValues = z.infer<typeof warrantyValues>;

export interface WarrantyFormProps {
  pinnedAssetId: string;
  pinnedAssetLabel?: string | undefined;
  /** Correcting: the version these terms replace, which fills the form. */
  corrects?: AssetWarrantyRead | undefined;
  client?: CommandClient | undefined;
  back?: CommandFormBack | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}

/** Records a supplier's cover on a vehicle, or replaces one that was written wrong (#767). */
export function WarrantyForm({
  pinnedAssetId,
  pinnedAssetLabel,
  corrects,
  client = commandClient,
  back,
  onDone,
  onDismiss,
}: WarrantyFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [warrantyId] = useState(() => crypto.randomUUID());
  const [intent] = useState(() => createCommandIntent<RecordWarrantyPayload>(client, "record-warranty", 1));
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: assetWarrantiesQueryOptions(session?.workspaceSlug, pinnedAssetId).queryKey,
    });

  async function send({ files, ...terms }: WarrantyValues): Promise<CommandFormSent> {
    const result = await intent.submit(
      {
        warrantyId,
        assetId: pinnedAssetId,
        ...terms,
        ...(corrects === undefined ? {} : { supersedesWarrantyId: corrects.id }),
      },
      files.length > 0 ? { sourceArtifactIds: files } : {},
    );
    if (result.ok) await refresh();
    return result;
  }

  const state = useCommandForm(warrantyValues, "record-warranty", 1, {
    defaults: () => ({
      files: [],
      ...(corrects === undefined
        ? {}
        : {
            startDate: corrects.startDate,
            endDate: corrects.endDate,
            supplierId: corrects.supplier.id,
            ...(corrects.kmLimit === null ? {} : { kmLimit: corrects.kmLimit }),
            ...(corrects.note === null ? {} : { note: corrects.note }),
          }),
    }),
    success: { namespace: "assets", message: corrects === undefined ? "warrantyRecorded" : "warrantyCorrected" },
    send,
    onDone: () => onDone?.(),
    onDismiss,
    client,
  });
  const command =
    corrects === undefined ? "record-warranty" : ({ command: "record-warranty", intent: "correct" } as const);

  return (
    <FormLayout
      kind="record"
      form={state}
      surface="panel"
      title={label(command)}
      pinned={<PinnedAssetField assetId={pinnedAssetId} label={pinnedAssetLabel} />}
      back={back}
      informativeCodes={INFORMATIVE_CODES}
      onReload={async () => {
        await refresh();
        onDismiss();
      }}
      command={command}
    >
      <SupplierField
        name="supplierId"
        label={t("assets.warranties.supplier")}
        selected={corrects && { id: corrects.supplier.id, displayName: corrects.supplier.name }}
        client={client}
      />
      <TextField
        name="note"
        label={t("assets.warranties.note")}
        help={t("assets.warranties.noteHelp")}
        maxLength={500}
      />
      <FormPair pair="issued-expires">
        <DateField name="startDate" label={t("assets.warranties.startDate")} quickDays={false} />
        <DateField name="endDate" label={t("assets.warranties.endDate")} quickDays={false} />
      </FormPair>
      <QuantityField
        name="kmLimit"
        label={t("assets.warranties.kmLimit")}
        help={t("assets.warranties.kmLimitHelp")}
        unit={t("form.units.km")}
      />
      <FileField
        name="files"
        label={t("assets.warranties.files")}
        help={corrects !== undefined && corrects.artifacts.length > 0 ? t("assets.warranties.filesKept") : undefined}
        accept="image/jpeg,image/png,image/webp,application/pdf"
        camera
      />
    </FormLayout>
  );
}
