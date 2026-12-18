import { z } from "zod";
import { useTranslation } from "react-i18next";
import { changeMyPinPayload, type CommandResult } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { PinField } from "@/components/form/fields.js";
import { FormLayout, FormPair } from "@/components/form/form-layout.js";
import { useCommandForm } from "@/components/use-command-form.js";
import type { CommandClient } from "../commands/instance.js";

const { currentPin, newPin } = changeMyPinPayload.shape;

/**
 * What the member types: the contract's two PINs plus the new one again. The
 * repeat never leaves the device; the transform drops it and the pipe holds
 * the rest to the contract. The two cross-field rules name their own sentence.
 */
export const changeMyPinForm = z
  .object({ currentPin, newPin, confirmPin: z.string().min(1) })
  .superRefine((values, issues) => {
    if (values.newPin === values.currentPin) {
      issues.addIssue({ code: "custom", path: ["newPin"], params: { message: "pin.errors.unchanged" } });
    }
    if (values.confirmPin !== values.newPin) {
      issues.addIssue({ code: "custom", path: ["confirmPin"], params: { message: "pin.errors.mismatch" } });
    }
  })
  .transform(({ currentPin: current, newPin: chosen }) => ({ currentPin: current, newPin: chosen }))
  .pipe(changeMyPinPayload);

interface ChangeMyPinFormProps {
  /**
   * `quick-entry`: the side panel from My settings. `edit-in-place`: the page a
   * member meets at first sign-in, where there is nothing behind it to go back to.
   */
  kind: "quick-entry" | "edit-in-place";
  /** The page at first sign-in asks to choose, not to change. */
  title?: string | undefined;
  description?: string | undefined;
  /** The page at first sign-in has no Cancel: leaving it means signing out. */
  cancelLabel?: string | undefined;
  client?: CommandClient | undefined;
  onDone?: ((outcome: CommandResult) => void) | undefined;
  onDismiss: () => void;
}

/** The member replaces their own PIN (`change-my-pin`): the one they hold, then the new one twice. */
export function ChangeMyPinForm({ kind, title, description, cancelLabel, client, onDone, onDismiss }: ChangeMyPinFormProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const form = useCommandForm(changeMyPinForm, "change-my-pin", 1, {
    defaults: () => ({ currentPin: "", newPin: "", confirmPin: "" }),
    success: { namespace: "users", message: "pinChanged" },
    onDone,
    onDismiss,
    client,
  });

  return (
    <FormLayout
      kind={kind}
      form={form}
      title={title ?? label("change-my-pin")}
      description={description ?? t("pin.changeHint")}
      hint={t("pin.otherDevices")}
      cancelLabel={cancelLabel}
    >
      <PinField name="currentPin" label={t("pin.current")} autoComplete="current-password" />
      <FormPair pair="pin-confirm">
        <PinField name="newPin" label={t("pin.new")} help={t("pin.newHelp")} autoComplete="new-password" />
        <PinField name="confirmPin" label={t("pin.confirm")} autoComplete="new-password" />
      </FormPair>
    </FormLayout>
  );
}
