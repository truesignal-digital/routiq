import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { endWarrantyPayload, type AssetWarrantyRead, type EndWarrantyPayload } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import type { CommandFormBack } from "@/components/command-form.js";
import { NoteField } from "@/components/form/fields.js";
import { FormLayout } from "@/components/form/form-layout.js";
import { useCommandForm, type CommandFormSent } from "@/components/use-command-form.js";
import { useActiveSession } from "../../auth/store.js";
import { commandClient, type CommandClient } from "../../commands/instance.js";
import { createCommandIntent } from "../../commands/intent.js";
import { PinnedAssetField } from "../PinnedAssetField.js";
import { assetWarrantiesQueryOptions } from "./useAssetWarranties.js";

const INFORMATIVE_CODES = ["ASSET_NOT_OPERATIONAL", "WARRANTY_NOT_CURRENT"] as const;
const endValues = z.object({ reason: endWarrantyPayload.shape.reason });

/** Stops a warranty before its last day; the row stays, with the reason. */
export function EndWarrantyForm({
  warranty,
  pinnedAssetId,
  pinnedAssetLabel,
  client = commandClient,
  back,
  onDone,
  onDismiss,
}: {
  warranty: AssetWarrantyRead;
  pinnedAssetId: string;
  pinnedAssetLabel?: string | undefined;
  client?: CommandClient | undefined;
  back?: CommandFormBack | undefined;
  onDone?: (() => void) | undefined;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [warrantyId] = useState(() => crypto.randomUUID());
  const [intent] = useState(() => createCommandIntent<EndWarrantyPayload>(client, "end-warranty", 1));
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: assetWarrantiesQueryOptions(session?.workspaceSlug, pinnedAssetId).queryKey,
    });

  async function send({ reason }: z.infer<typeof endValues>): Promise<CommandFormSent> {
    const result = await intent.submit({ warrantyId, assetId: pinnedAssetId, endsWarrantyId: warranty.id, reason });
    if (result.ok) await refresh();
    return result;
  }

  const state = useCommandForm(endValues, "end-warranty", 1, {
    defaults: () => ({}),
    success: { namespace: "assets", message: "warrantyEnded" },
    send,
    onDone: () => onDone?.(),
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind="decision"
      form={state}
      surface="panel"
      title={label("end-warranty")}
      description={t("assets.warranties.endHint", { supplier: warranty.supplier.name })}
      tone="destructive"
      pinned={<PinnedAssetField assetId={pinnedAssetId} label={pinnedAssetLabel} />}
      back={back}
      informativeCodes={INFORMATIVE_CODES}
      onReload={async () => {
        await refresh();
        onDismiss();
      }}
    >
      <NoteField name="reason" label={t("assets.warranties.endReason")} maxLength={500} />
    </FormLayout>
  );
}
