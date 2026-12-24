import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { addOrRenewDocumentPayload, type AddOrRenewDocumentPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import type { CommandFormBack } from "@/components/command-form.js";
import { ErrorBanner } from "@/components/error-banner.js";
import { DateField } from "@/components/form/date-fields.js";
import { ChoiceField, FileField, TextField } from "@/components/form/fields.js";
import { FormLayout, FormOptional } from "@/components/form/form-layout.js";
import { VehicleField } from "@/components/form/search-field.js";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { PinnedAssetField } from "../assets/PinnedAssetField.js";
import { useActiveSession } from "../auth/store.js";
import { useCategories } from "../categories/useCategories.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent } from "../commands/intent.js";
import { formatDate, localizedLabel } from "../lib/format.js";
import { documentToReplace, renewalDefaults, type AssetDocument } from "./model.js";
import { useAssetDocuments } from "./useDocuments.js";

/** Refusals that describe the asset or the document, not a failed save. */
const INFORMATIVE_CODES = ["ASSET_NOT_OPERATIONAL", "DOCUMENT_ALREADY_SUPERSEDED"] as const;

const documentValues = addOrRenewDocumentPayload
  .omit({ documentId: true, supersedesDocumentId: true })
  .extend({ files: z.array(z.uuid()) });
type DocumentValues = z.infer<typeof documentValues>;

export interface DocumentFormProps {
  surface: "dialog" | "panel";
  /** The vehicle the document belongs to; without one, the form asks which. */
  pinnedAssetId?: string | undefined;
  pinnedAssetLabel?: string | undefined;
  /** Renew mode: the document being superseded pre-fills the form. */
  renews?: AssetDocument | undefined;
  client?: CommandClient | undefined;
  back?: CommandFormBack | undefined;
  /** After the document committed and this asset's documents were refreshed. */
  onDone?: ((renewed: boolean) => void) | undefined;
  onDismiss: () => void;
}

/**
 * Adds a document to a vehicle, or renews one. A renewal is a new document
 * that supersedes the old; nothing already on file is edited. Someone who adds
 * the new insurance is offered the renewal: left beside the old one, the old
 * one would go on expiring.
 */
export function DocumentForm({
  surface,
  pinnedAssetId,
  pinnedAssetLabel,
  renews,
  client = commandClient,
  back,
  onDone,
  onDismiss,
}: DocumentFormProps) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const typesQuery = useCategories("DOCUMENT_TYPE");
  const [documentId] = useState(() => crypto.randomUUID());
  const [intent] = useState(() =>
    createCommandIntent<AddOrRenewDocumentPayload>(client, "add-or-renew-document", 1),
  );
  const [keptDocumentId, setKeptDocumentId] = useState<string>();
  const renewing = renews !== undefined;

  // The vehicle's own documents, and the fleet reads that list what expires.
  const invalidate = (assetId: string) =>
    Promise.all(
      [["asset", assetId, "documents"], ["attention"]].map((read) =>
        queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, ...read] }),
      ),
    );

  async function send({ files, ...values }: DocumentValues): Promise<CommandFormSent> {
    const result = await intent.submit(
      { documentId, ...values, ...(replaced === undefined ? {} : { supersedesDocumentId: replaced.id }) },
      files.length > 0 ? { sourceArtifactIds: files } : {},
    );
    if (result.ok) await invalidate(values.assetId);
    return result;
  }

  const document = useCommandForm(documentValues, "add-or-renew-document", 1, {
    defaults: () => ({
      files: [],
      ...(pinnedAssetId === undefined ? {} : { assetId: pinnedAssetId }),
      ...renewalDefaults(renews),
    }),
    success: () => ({ namespace: "documents", message: replaced === undefined ? "added" : "renewed" }),
    send,
    onDone: () => onDone?.(replaced !== undefined),
    onDismiss,
    client,
  });

  const [assetId, typeCode] = document.form.watch(["assetId", "documentTypeCode"]) as (string | undefined)[];
  const onFile = useAssetDocuments(renewing ? undefined : assetId);
  const older = renewing ? undefined : documentToReplace(onFile.data?.documents ?? [], typeCode);
  const replaced = renews ?? (older?.id === keptDocumentId ? undefined : older);

  return (
    <FormLayout
      kind="record"
      form={document}
      surface={surface}
      title={
        renews
          ? t("documents.renewTitle", { name: renews.title ?? localizedLabel(renews.type) })
          : label("add-or-renew-document")
      }
      pinned={
        pinnedAssetId === undefined ? undefined : (
          <PinnedAssetField assetId={pinnedAssetId} label={pinnedAssetLabel} />
        )
      }
      back={back}
      informativeCodes={INFORMATIVE_CODES}
      onReload={async () => {
        if (pinnedAssetId !== undefined) await invalidate(pinnedAssetId);
        onDismiss();
      }}
      command={renews ? { command: "add-or-renew-document", intent: "renew" } : "add-or-renew-document"}
      ready={!typesQuery.isError && !onFile.isLoading}
    >
      {pinnedAssetId === undefined && <VehicleField name="assetId" label={t("vehicle.forms.pinnedVehicle")} />}
      {typesQuery.isError && <ErrorBanner message={t("documents.typesFailed")} />}
      <ChoiceField
        name="documentTypeCode"
        label={t("documents.fields.type")}
        placeholder={t("assets.form.choose")}
        disabled={renewing || typesQuery.isError}
        options={(typesQuery.data ?? []).map((type) => ({ value: type.code, label: localizedLabel(type) }))}
      />
      {older !== undefined && (
        <Label className="flex min-h-11 items-start gap-2 text-sm font-normal md:min-h-0">
          <Checkbox
            className="mt-0.5"
            checked={replaced !== undefined}
            onCheckedChange={(checked) => setKeptDocumentId(checked ? undefined : older.id)}
          />
          {t("documents.replaces", {
            name: older.title ?? localizedLabel(older.type),
            date: formatDate(older.expiresAt, i18n.language),
          })}
        </Label>
      )}
      <DateField name="expiresAt" label={t("documents.fields.expiresAt")} quickDays={false} />
      <FileField
        name="files"
        label={t("vehicle.forms.evidence.files")}
        accept="image/jpeg,image/png,image/webp,application/pdf"
        camera
      />
      <FormOptional>
        <TextField name="documentNumber" label={t("documents.fields.number")} maxLength={100} />
        <DateField name="issuedAt" label={t("documents.fields.issuedAt")} />
        <TextField name="title" label={t("documents.fields.title")} maxLength={200} />
      </FormOptional>
    </FormLayout>
  );
}
