import { useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  CONSOLE_REASON_MAX,
  consoleReason,
  type ConsoleCommand,
  type ConsoleWorkspace,
} from "@routiq/contracts/console";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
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

/** Give each question its own `key`, so it starts empty. */
export function SwitchDialog({
  company,
  ask,
  open,
  onClose,
  onAccepted,
}: {
  company: ConsoleWorkspace;
  ask: Ask;
  open: boolean;
  onClose: () => void;
  onAccepted: (commandId: string) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [error, setError] = useState<unknown>();
  const [leaving, setLeaving] = useState(false);
  const attempt = useRef<Pick<ConsoleCommand, "envelope"> & { reason: string }>(undefined);
  const form = useForm({ resolver: zodResolver(consoleReason), defaultValues: { reason: "" } });
  useErrorsInLanguage(form);
  const sending = form.formState.isSubmitting;
  const module = t(`modules.${ask.code}.name`);
  const words = { module, company: company.name };

  function leave() {
    if (sending) return;
    if (form.getValues("reason").trim() === "") onClose();
    else setLeaving(true);
  }

  async function send({ reason }: { reason: string }) {
    setError(undefined);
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
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && leave()}>
      <DialogContent
        showCloseButton={false}
        className="top-auto bottom-0 left-0 max-w-none translate-x-0 translate-y-0 rounded-b-none sm:max-w-none md:top-1/2 md:bottom-auto md:left-1/2 md:max-w-md md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-b-xl"
      >
        <DialogHeader>
          <DialogTitle className="leading-snug">
            {ask.enabled ? t("switch.on.title", words) : t("switch.off.title", words)}
          </DialogTitle>
          <p className="text-xs break-all text-muted-foreground">{t("company.code", { code: company.slug })}</p>
          <DialogDescription>{ask.enabled ? t("switch.on.body") : t("switch.off.body")}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="grid gap-4" noValidate onSubmit={(event) => void form.handleSubmit(send)(event)}>
            <FormField
              control={form.control}
              name="reason"
              render={({ field }) => (
                <FormItem>
                  <div className="flex gap-1">
                    <FormLabel>{t("switch.reason")}</FormLabel>
                    <span aria-hidden className="leading-none text-destructive">
                      *
                    </span>
                  </div>
                  <FormControl>
                    <Textarea aria-required maxLength={CONSOLE_REASON_MAX} readOnly={sending} {...field} />
                  </FormControl>
                  <FormDescription>{t("switch.reasonHint")}</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            {error !== undefined && <ErrorBanner message={failureText(t, error)} />}
            <DialogFooter className="rounded-b-none md:rounded-b-xl">
              <Button type="button" variant="outline" disabled={sending} onClick={leave}>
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
        <LeaveDialog open={leaving} onStay={() => setLeaving(false)} onLeave={onClose} />
      </DialogContent>
    </Dialog>
  );
}

function LeaveDialog({ open, onStay, onLeave }: { open: boolean; onStay: () => void; onLeave: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onStay()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t("switch.leave.title")}</DialogTitle>
          <DialogDescription>{t("switch.leave.body")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onStay}>
            {t("switch.leave.stay")}
          </Button>
          <Button type="button" variant="destructive" onClick={onLeave}>
            {t("switch.leave.leave")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Without a clear refusal the change may have gone through, and the person must hear that. */
function failureText(t: TFunction, error: unknown): string {
  if (!(error instanceof ConsoleError) || error.code === "INTERNAL") return t("switch.failed");
  if (error.code === "UNREACHABLE") return t("switch.unanswered");
  return errorText(t, error);
}
