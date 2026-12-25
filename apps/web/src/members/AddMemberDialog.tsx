import { useEffect, useMemo, useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { useCommandLabel } from "@/commands/labels.js";
import { z } from "zod";
import type { AddMemberPayload, LinkPersonLoginPayload, MemberBranchScope } from "@routiq/contracts";
import { Button } from "@/components/ui/button";
import {
  FormDialog,
  FormDialogCancel,
  FormDialogFields,
  FormDialogFooter,
  FormDialogHeader,
} from "@/components/command-form.js";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrorBanner } from "@/components/error-banner.js";
import { useCurrentBranch } from "../shell/branch-context.js";
import { scopedByBranch } from "../auth/me.js";
import { notifyCommandSuccess } from "@/lib/notify.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { BranchScopeField, isBranchScopeChosen, type BranchOption } from "./BranchScopeField.js";
import { suggestedRole, type LoginPerson } from "./login-person.js";
import {
  pickableRoles,
  type MemberActor,
} from "./permissions.js";
import { MIN_PIN_LENGTH } from "./pin.js";

interface AddMemberValues {
  displayName: string;
  username: string;
  role: string;
  pin: string;
  confirmPin: string;
}

const EMPTY: AddMemberValues = {
  displayName: "",
  username: "",
  role: "",
  pin: "",
  confirmPin: "",
};

/**
 * Hiring, as one command. The PIN is typed here and never read back: the admin
 * reads it to the new member, and after this dialog closes it exists only as a
 * hash — there is no email flow to fall back on (§6a guard 1).
 *
 * Opened on a `person`, it starts from what is known of them and links the new
 * login to them, so their planned work shows as theirs without a second form.
 */
export function AddMemberDialog({
  open,
  onOpenChange,
  branches,
  actor,
  person,
  onAdded,
  client = commandClient,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branches: readonly BranchOption[];
  /** Who is hiring: decides the roles offered and the branches they may give. */
  actor: MemberActor | undefined;
  /** The person this login is for; read when the dialog opens. */
  person?: LoginPerson | undefined;
  onAdded: () => void;
  client?: CommandClient;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const ref = person === undefined ? "add-member" : ({ command: "add-member", intent: "person" } as const);
  const [principalId, setPrincipalId] = useState(() => crypto.randomUUID());
  // role-config: an actor gives only the roles and branches they hold (ADR-0009).
  const actorScope: MemberBranchScope = actor?.branchScope ?? "ALL";
  const roleOptions = pickableRoles(actor);
  const pickerBranches = useMemo(
    () => scopedByBranch(actorScope, [...branches], (branch) => branch.id),
    [actorScope, branches],
  );
  const { currentBranch } = useCurrentBranch();
  const homeBranchId = person === undefined ? currentBranch?.id : person.branchId;
  const startScope: MemberBranchScope =
    homeBranchId !== undefined && (actorScope === "ALL" || actorScope.includes(homeBranchId)) ? [homeBranchId] : actorScope;
  const start: AddMemberValues = {
    ...EMPTY,
    displayName: person?.displayName ?? "",
    role: (person === undefined ? undefined : suggestedRole(person, roleOptions)) ?? "",
  };
  const [branchScope, setBranchScope] = useState<MemberBranchScope>(startScope);
  const [errorCode, setErrorCode] = useState<string>();
  const intent = useRef<CommandIntent<AddMemberPayload> | undefined>(undefined);

  const formSchema = useMemo(
    () =>
      z
        .object({
          displayName: z.string().trim().min(1, t("form.errors.required")).max(120),
          username: z.string().trim().min(1, t("form.errors.required")).max(80),
          role: z.string().min(1, t("form.errors.required")),
          pin: z
            .string()
            .min(MIN_PIN_LENGTH, t("users.form.pinTooShort", { min: MIN_PIN_LENGTH }))
            .max(64),
          confirmPin: z.string(),
        })
        .refine((values) => values.pin === values.confirmPin, {
          path: ["confirmPin"],
          message: t("users.form.pinMismatch"),
        }),
    [t],
  );

  const form = useForm<AddMemberValues>({
    resolver: zodResolver(formSchema),
    mode: "onChange",
    defaultValues: start,
  });

  // Each opening hires a different person: fresh id, and no PIN left in the
  // fields from the last one.
  useEffect(() => {
    if (!open) return;
    setPrincipalId(crypto.randomUUID());
    setBranchScope(startScope);
    setErrorCode(undefined);
    form.reset(start);
    // Per opening only: actorScope is a fresh array on every /v1/me read.
  }, [open, form]);


  async function onSubmit(values: AddMemberValues) {
    if (!isBranchScopeChosen(branchScope)) return;
    setErrorCode(undefined);
    intent.current ??= createCommandIntent<AddMemberPayload>(client, "add-member", 2);

    const result = await intent.current.submit({
      principalId,
      displayName: values.displayName.trim(),
      username: values.username.trim(),
      pin: values.pin,
      role: values.role as AddMemberPayload["role"],
      branchScope,
    });

    if (!result.ok) {
      // The username collision is about one field, so it is answered on that
      // field rather than as a banner the admin has to translate into an edit.
      if (result.code === "USERNAME_TAKEN") {
        form.setError("username", { message: t("errors.USERNAME_TAKEN") });
        return;
      }
      setErrorCode(result.code);
      return;
    }

    const linked =
      person === undefined ||
      (
        await createCommandIntent<LinkPersonLoginPayload>(client, "link-person-login", 1).submit(
          { personId: person.id, principalId },
          { expectedVersion: person.rowVersion },
        )
      ).ok;
    notifyCommandSuccess("users", person === undefined ? "added" : "loginCreated", result.outcome.warnings, {
      values: { name: values.displayName.trim(), username: values.username.trim() },
      ...(linked ? {} : { extraLines: [t("persons.login.notLinked", { name: person.displayName })] }),
    });
    // Nothing carries the PIN out of this function: the form is emptied before
    // the dialog closes, so no later render can hold it.
    form.reset(EMPTY);
    await queryClient.invalidateQueries({
      queryKey: ["ws", session?.workspaceSlug, "members"],
    });
    onAdded();
    onOpenChange(false);
  }

  return (
    <FormDialog open={open} onClose={() => onOpenChange(false)}>
        <FormDialogHeader
          title={label(ref)}
          description={t("users.add.description")}
        />

        <Form {...form}>
          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(event) => void form.handleSubmit(onSubmit)(event)}
          >
            <FormDialogFields>
            {errorCode && <ErrorBanner code={errorCode} />}

            <FormField
              control={form.control}
              name="displayName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("users.form.displayName")}</FormLabel>
                  <FormControl>
                    <Input type="text" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("users.form.role")}</FormLabel>
                  <Select
                    value={field.value || null}
                    onValueChange={(value) => field.onChange(value ?? "")}
                  >
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder={t("users.form.rolePlaceholder")} />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {roleOptions.map((role) => (
                        <SelectItem key={role} value={role}>
                          {t(`users.roles.${role}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {person === undefined && field.value === "DRIVER" && (
                    <FormDescription>{t("users.form.driverHint")}</FormDescription>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            <BranchScopeField
              branches={pickerBranches}
              value={branchScope}
              onChange={setBranchScope}
              allowAll={actorScope === "ALL"}
            />

            <FormField
              control={form.control}
              name="username"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("users.form.username")}</FormLabel>
                  <FormControl>
                    <Input
                      type="text"
                      autoComplete="off"
                      autoCapitalize="none"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="pin"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("users.form.pin")}</FormLabel>
                  <FormControl>
                    <Input
                      type="password"
                      inputMode="numeric"
                      autoComplete="new-password"
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>{t("users.form.pinHint", { min: MIN_PIN_LENGTH })}</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="confirmPin"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("users.form.confirmPin")}</FormLabel>
                  <FormControl>
                    <Input
                      type="password"
                      inputMode="numeric"
                      autoComplete="new-password"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            </FormDialogFields>

            <FormDialogFooter>
              <FormDialogCancel onDismiss={() => onOpenChange(false)}>
                {t("users.form.cancel")}
              </FormDialogCancel>
              <Button
                type="submit"
                className="flex-1 sm:flex-none"
                disabled={form.formState.isSubmitting || !isBranchScopeChosen(branchScope)}
              >
                {form.formState.isSubmitting
                  ? label(ref, "submitting")
                  : label(ref, "submit")}
              </Button>
            </FormDialogFooter>
          </form>
        </Form>
    </FormDialog>
  );
}
