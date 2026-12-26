import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  useForm,
  type DefaultValues,
  type FieldErrors,
  type FieldValues,
  type Path,
  type UseFormReturn,
} from "react-hook-form";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { z } from "zod";
import type { CommandResult, NextStep } from "@routiq/contracts";
import { commandClient, type CommandClient } from "@/commands/instance.js";
import { createCommandIntent } from "@/commands/intent.js";
import type { CommandName } from "@/commands/labels.js";
import type { NotifyNamespace, NotifyValues } from "@/lib/notify.js";
import type { CommandFormDone, FormIssue } from "@/components/command-form.js";
import { useAnnounce } from "../next-step/useAnnounce.js";
import type { NextStepAsk } from "../next-step/useNextStep.js";

/** The success toast: `<namespace>.notify.success.<message>`. */
export interface CommandFormSuccess {
  namespace: NotifyNamespace;
  message: string;
  values?: NotifyValues | undefined;
}

/**
 * What a form that sends more than its one command reports back: the outcome
 * the toast describes, or the first refusal's code for the banner.
 */
export type CommandFormSent =
  | { ok: true; outcome: CommandResult; extraLines?: readonly string[] | undefined }
  | { ok: false; code: string };

export interface UseCommandFormOptions<Values extends FieldValues, Payload> {
  /** Called once per opening: mint record ids here, so a retry replays them. */
  defaults: () => DefaultValues<Values>;
  success: CommandFormSuccess | ((outcome: CommandResult, values: Values) => CommandFormSuccess);
  /**
   * Replaces the one command intent, for a form whose values become more than
   * one command (Log fuel: an expense, then a reading). It keeps its own
   * intents, so a retry replays them too.
   */
  send?: ((payload: Payload) => Promise<CommandFormSent>) | undefined;
  /**
   * What the form knows of the record, for "who acts next" above its buttons
   * and in the confirmation. Undefined while too little is filled to ask.
   */
  next?: ((values: Values) => NextStepAsk | undefined) | undefined;
  /** The reader's own next act, as a button on the confirmation. */
  followUp?: ((steps: readonly NextStep[], values: Values, outcome: CommandResult) => CommandFormDone["action"]) | undefined;
  /** After the command committed, before the surface closes. */
  onDone?: ((outcome: CommandResult) => void) | undefined;
  onDismiss: () => void;
  client?: CommandClient | undefined;
}

export interface CommandFormState<Values extends FieldValues, Payload> {
  form: UseFormReturn<Values, unknown, Payload>;
  /** The schema the form validates with: the field kit reads "required" from it. */
  schema: z.ZodType<Payload, Values>;
  next: ((values: Values) => NextStepAsk | undefined) | undefined;
  /** Spread onto `<CommandForm>`. */
  formProps: {
    command: CommandName;
    error: string | undefined;
    issues: readonly FormIssue[];
    attempt: number;
    ready: true;
    submitting: boolean;
    /** The member changed a value, also one picked from a list or a calendar. */
    changed: boolean;
    done: CommandFormDone | undefined;
    onSubmit: () => void;
    onDismiss: () => void;
  };
}

/**
 * One command form: react-hook-form validated by the contract's own payload
 * schema, one command intent per opening (so a retry of the same values replays
 * the same envelope, and reopening the form mints a new one), the server's
 * refusal code for the banner, and the success toast. A host that keeps the
 * form mounted while closed must remount it to open it again.
 */
export function useCommandForm<Values extends FieldValues, Payload>(
  schema: z.ZodType<Payload, Values>,
  command: CommandName,
  version: number,
  options: UseCommandFormOptions<Values, Payload>,
): CommandFormState<Values, Payload> {
  const { t } = useTranslation();
  const { client = commandClient, onDismiss } = options;
  const [intent] = useState(() => createCommandIntent<Payload>(client, command, version));
  const [defaultValues] = useState(options.defaults);
  const [error, setError] = useState<string>();
  const { done, announce } = useAnnounce();
  const form = useForm<Values, unknown, Payload>({
    resolver: zodResolver(schema, { error: (issue) => issueMessage(t, issue) }),
    defaultValues,
    // `CommandForm` moves the cursor: to the one field to fix, or to the list of them.
    shouldFocusError: false,
  });
  const { dirtyFields, errors, isSubmitted, isSubmitting, submitCount } = form.formState;

  const send = form.handleSubmit(async (payload) => {
    setError(undefined);
    const result: CommandFormSent =
      options.send === undefined ? await intent.submit(payload) : await options.send(payload);
    if (!result.ok) {
      setError(result.code);
      return;
    }
    const { outcome } = result;
    const values = form.getValues();
    const success = typeof options.success === "function" ? options.success(outcome, values) : options.success;
    const extraLines = "extraLines" in result ? result.extraLines : undefined;
    const stays = await announce({
      ...success,
      outcome,
      extraLines,
      next: options.next?.(values),
      followUp: (steps) => options.followUp?.(steps, values, outcome),
    });
    options.onDone?.(outcome);
    if (!stays) onDismiss();
  });

  const issues = isSubmitted
    ? fieldIssues(errors).map(({ name, message }) => ({
        name,
        message,
        focus: () => form.setFocus(name as Path<Values>),
      }))
    : [];

  return {
    form,
    schema,
    next: options.next,
    formProps: {
      command,
      error,
      issues,
      attempt: submitCount,
      ready: true,
      submitting: isSubmitting,
      changed: Object.keys(dirtyFields).length > 0,
      done,
      onSubmit: () => void send(),
      onDismiss,
    },
  };
}

type Issue = Parameters<NonNullable<NonNullable<Parameters<typeof zodResolver>[1]>["error"]>>[0];

/** The contract's rule, said in the reader's language: never its English default. */
function issueMessage(t: TFunction, issue: Issue): string {
  const { input } = issue as { input?: unknown };
  if (input === undefined || input === null || input === "") return t("form.errors.required");
  const bound = issue as { origin?: string; minimum?: unknown; maximum?: unknown; inclusive?: boolean };
  const text = bound.origin === "string";
  switch (issue.code) {
    case "too_small":
      if (text && Number(bound.minimum) <= 1) return t("form.errors.required");
      if (!text && bound.inclusive === false) return t("form.errors.above", { min: Number(bound.minimum) });
      return t(text ? "form.errors.tooShort" : "form.errors.min", { min: Number(bound.minimum) });
    case "too_big":
      return t(text ? "form.errors.tooLong" : "form.errors.max", { max: Number(bound.maximum) });
    case "custom": {
      // A form's own rule names its sentence and the values in it (`params: { message: key, ...values }`).
      const { message: key, ...values } = (issue as { params?: Record<string, unknown> }).params ?? {};
      return typeof key === "string" ? t(key, values) : t("form.errors.invalid");
    }
    default: {
      // Text the kit read no number from is NaN here; litres then say which numbers they take.
      const { inst } = issue as { inst?: { _zod?: { bag?: { multipleOf?: unknown } } } };
      return t(inst?._zod?.bag?.multipleOf === 0.1 ? "form.errors.oneDecimal" : "form.errors.invalid");
    }
  }
}

function fieldIssues(errors: FieldErrors, prefix = ""): { name: string; message: string }[] {
  return Object.entries(errors).flatMap(([key, value]) => {
    if (typeof value !== "object" || value === null) return [];
    const name = `${prefix}${key}`;
    const { message } = value as { message?: unknown };
    if (typeof message === "string") return [{ name, message }];
    return fieldIssues(value as FieldErrors, `${name}.`);
  });
}
