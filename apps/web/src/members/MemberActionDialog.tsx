import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useCommandLabel, type CommandName } from "@/commands/labels.js";
import {
  type DeactivateMemberPayload,
  type MemberListItem,
  type ResetMemberPinPayload,
} from "@routiq/contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorBanner } from "@/components/error-banner.js";
import { notifyCommandSuccess } from "@/lib/notify.js";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import {
  canEditMemberRole,
  canManageMember,
  type MemberActor,
} from "./permissions.js";
import { MIN_PIN_LENGTH } from "./pin.js";

export type MemberActionKey = "edit" | "pin" | "deactivate" | "reactivate";

/** What the dialog here asks; `edit` has its own form (`EditMemberForm`). */
export type MemberDialogAction = Exclude<MemberActionKey, "edit">;

/** The command each action sends, whose words name it on the menu and in the dialog. */
export const MEMBER_ACTION_COMMANDS: Record<MemberActionKey, CommandName> = {
  edit: "update-member-role",
  pin: "reset-member-pin",
  deactivate: "deactivate-member",
  reactivate: "reactivate-member",
};

/**
 * Which actions a member's row offers this actor. A deactivated member has
 * exactly one way back and nothing else: editing someone who cannot
 * log in would write an audit event about a decision nobody made.
 *
 * role-config: a member the actor may not manage (a role they cannot grant, or
 * outside their branches) offers nothing, and nobody edits themselves.
 */
export function memberActions(
  member: MemberListItem,
  actor: MemberActor | undefined,
): MemberActionKey[] {
  if (!canManageMember(actor, member)) return [];
  if (member.status === "DEACTIVATED") return ["reactivate"];
  const actions: MemberActionKey[] = [];
  if (canEditMemberRole(actor, member)) actions.push("edit");
  // A membership with no credential has no PIN to reset — only a login has one.
  if (member.username !== null) actions.push("pin");
  actions.push("deactivate");
  return actions;
}

const MEMBER_ACTION_SUCCESS: Record<MemberDialogAction, string> = {
  pin: "pinReset",
  deactivate: "deactivated",
  reactivate: "reactivated",
};

type Outcome =
  | { kind: "form" }
  | { kind: "conflict" }
  | { kind: "error"; code: string };

/**
 * One member command, asked for and answered in place. The guard refusals —
 * LAST_DIRECTOR, SELF_DEACTIVATION — are answers about this person that the admin
 * has to read, so they replace nothing and appear in the open dialog rather
 * than as a toast that outlives it.
 */
export function MemberActionDialog({
  member,
  action,
  client = commandClient,
  onDismiss,
}: {
  member: MemberListItem;
  action: MemberDialogAction;
  client?: CommandClient;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const queryClient = useQueryClient();
  const session = useActiveSession();

  const [outcome, setOutcome] = useState<Outcome>({ kind: "form" });
  const [submitting, setSubmitting] = useState(false);
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");

  // One intent per dialog, minted on first submit: a retry of the same edit
  // replays the same envelope instead of writing a second audit event.
  const pinIntent = useRef<CommandIntent<ResetMemberPinPayload> | undefined>(undefined);
  const statusIntent = useRef<CommandIntent<DeactivateMemberPayload> | undefined>(undefined);

  const pinValid = pin.length >= MIN_PIN_LENGTH && pin === confirmPin;

  const ready = !submitting && (action !== "pin" || pinValid);

  function invalidateMembers() {
    return queryClient.invalidateQueries({
      queryKey: ["ws", session?.workspaceSlug, "members"],
    });
  }

  async function submit() {
    if (!ready) return;
    setSubmitting(true);
    setOutcome({ kind: "form" });

    let result;
    if (action === "pin") {
      pinIntent.current ??= createCommandIntent<ResetMemberPinPayload>(
        client,
        "reset-member-pin",
        1,
      );
      result = await pinIntent.current.submit({
        principalId: member.principalId,
        pin,
      });
    } else {
      statusIntent.current ??= createCommandIntent<DeactivateMemberPayload>(
        client,
        action === "deactivate" ? "deactivate-member" : "reactivate-member",
        1,
      );
      result = await statusIntent.current.submit({ principalId: member.principalId });
    }

    setSubmitting(false);

    if (!result.ok) {
      if (result.code === "VERSION_CONFLICT") setOutcome({ kind: "conflict" });
      else setOutcome({ kind: "error", code: result.code });
      return;
    }

    // The PIN is dropped before the acknowledgement: the admin reads it off
    // their own hand, never off this screen or the toast.
    setPin("");
    setConfirmPin("");
    notifyCommandSuccess("users", MEMBER_ACTION_SUCCESS[action], result.outcome.warnings, {
      values: { name: member.displayName },
      ...(action === "pin"
        ? { extraLines: [t("users.notify.pinResetBody", { name: member.displayName })] }
        : {}),
    });
    await invalidateMembers();
    onDismiss();
  }

  async function reload() {
    await invalidateMembers();
    onDismiss();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{label(MEMBER_ACTION_COMMANDS[action])}</DialogTitle>
          <DialogDescription>
            {t(`users.actions.${action}Hint`, { name: member.displayName })}
          </DialogDescription>
        </DialogHeader>

        {outcome.kind === "conflict" ? (
          <>
            <div
              role="alert"
              className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning-foreground"
            >
              <p className="font-semibold">{t("users.actions.conflictTitle")}</p>
              <p className="mt-1">{t("users.actions.conflictBody")}</p>
            </div>
            <DialogFooter>
              <Button onClick={() => void reload()}>
                {t("users.actions.reload")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            {outcome.kind === "error" && <ErrorBanner code={outcome.code} />}

            {action === "pin" && (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="member-pin">{t("users.form.pin")}</Label>
                  <Input
                    id="member-pin"
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    value={pin}
                    onChange={(event) => setPin(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="member-confirm-pin">{t("users.form.confirmPin")}</Label>
                  <Input
                    id="member-confirm-pin"
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    value={confirmPin}
                    onChange={(event) => setConfirmPin(event.target.value)}
                  />
                  {confirmPin !== "" && confirmPin !== pin && (
                    <p className="text-sm text-destructive">{t("users.form.pinMismatch")}</p>
                  )}
                </div>
              </div>
            )}

            <DialogFooter>
              <Button
                variant="outline"
                className="flex-1 sm:flex-none"
                onClick={onDismiss}
              >
                {t("users.form.cancel")}
              </Button>
              <Button
                className="flex-1 sm:flex-none"
                variant={action === "deactivate" ? "destructive" : "default"}
                disabled={!ready}
                onClick={() => void submit()}
              >
                {label(MEMBER_ACTION_COMMANDS[action], submitting ? "submitting" : "submit")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
