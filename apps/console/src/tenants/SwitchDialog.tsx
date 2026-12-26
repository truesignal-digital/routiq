import { useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  CONSOLE_REASON_MAX,
  consoleReason,
  type ConsoleCommand,
  type ConsoleWorkspace,
} from "@routiq/contracts/console";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { ErrorBanner } from "@/components/error-banner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "../auth/error-text";
import { useErrorsInLanguage } from "../auth/use-errors-in-language";
import { ConsoleError } from "../lib/request";
import { switchModule } from "./api";
import type { ModuleCode } from "./labels";
import { workspaceKey } from "./queries";

/** The state somebody asked for, fixed when the window opened. */
export type Ask = { code: ModuleCode; enabled: boolean };

type Props = {
  company: ConsoleWorkspace;
  ask: Ask;
  onClose: () => void;
  onAccepted: (commandId: string) => void;
};

export function SwitchDialog({ open, ...props }: Props & { open: boolean }) {
  const { t } = useTranslation();
  const { company, ask, onClose } = props;
  const [sending, setSending] = useState(false);
  const words = { module: t(`modules.${ask.code}.name`), company: company.name };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !sending) onClose();
      }}
    >
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="leading-snug">
            {ask.enabled ? t("switch.on.title", words) : t("switch.off.title", words)}
          </DialogTitle>
          <DialogDescription>{ask.enabled ? t("switch.on.body") : t("switch.off.body")}</DialogDescription>
        </DialogHeader>
        <SwitchForm {...props} onSending={setSending} />
      </DialogContent>
    </Dialog>
  );
}

/** Mounted only while the window is open, so each question starts empty. */
function SwitchForm({
  company,
  ask,
  onClose,
  onAccepted,
  onSending,
}: Props & { onSending: (sending: boolean) => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [error, setError] = useState<unknown>();
  const attempt = useRef<Pick<ConsoleCommand, "envelope"> & { reason: string }>(undefined);
  const form = useForm({ resolver: zodResolver(consoleReason), defaultValues: { reason: "" } });
  useErrorsInLanguage(form);
  const sending = form.formState.isSubmitting;
  const module = t(`modules.${ask.code}.name`);

  async function send({ reason }: { reason: string }) {
    setError(undefined);
    onSending(true);
    // The same key again while nothing changed: an answer that got lost must not make a second change.
    if (attempt.current?.reason !== reason) {
      const envelope = { commandId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(), origin: "HUMAN_UI" as const };
      attempt.current = { reason, envelope };
    }
    const reread = () => client.refetchQueries({ queryKey: workspaceKey(company.slug) });
    try {
      const { commandId } = await switchModule(ask.enabled ? "enable-module" : "disable-module", {
        version: 3,
        envelope: attempt.current.envelope,
        payload: { workspaceSlug: company.slug, moduleCode: ask.code, reason },
      });
      await reread();
      onAccepted(commandId);
    } catch (refusal) {
      setError(refusal);
      // Shows a lock somebody else's change put on, or a session that ended.
      void reread();
    } finally {
      onSending(false);
    }
  }

  return (
    <Form {...form}>
      <form className="grid gap-4" noValidate onSubmit={(event) => void form.handleSubmit(send)(event)}>
        <FormField
          control={form.control}
          name="reason"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("switch.reason")}</FormLabel>
              <FormControl>
                <Textarea maxLength={CONSOLE_REASON_MAX} readOnly={sending} {...field} />
              </FormControl>
              <FormDescription>{t("switch.reasonHint")}</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        {error !== undefined && (
          <ErrorBanner
            message={
              error instanceof ConsoleError && error.code === "UNREACHABLE"
                ? t("switch.unanswered")
                : errorText(t, error)
            }
          />
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={sending} onClick={onClose}>
            {ask.enabled ? t("switch.on.cancel") : t("switch.off.cancel")}
          </Button>
          <Button type="submit" variant={ask.enabled ? "default" : "destructive"} disabled={sending}>
            {ask.enabled
              ? t(sending ? "switch.on.sending" : "switch.on.confirm", { module })
              : t(sending ? "switch.off.sending" : "switch.off.confirm", { module })}
          </Button>
        </DialogFooter>
      </form>
    </Form>
  );
}
