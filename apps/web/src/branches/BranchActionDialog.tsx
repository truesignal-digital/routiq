import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCommandLabel, type CommandLabelRef } from "@/commands/labels.js";
import type { BranchListItem, SetBranchStatusPayload } from "@routiq/contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorBanner } from "@/components/error-banner.js";
import { notifyCommandSuccess } from "@/lib/notify.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { useInvalidateBranches } from "./useBranches.js";

export type BranchActionKey = "edit" | "deactivate" | "reactivate";

/** What the dialog here asks; `edit` has its own form (`EditBranchForm`). */
export type BranchDialogAction = Exclude<BranchActionKey, "edit">;

/** The command each action sends, whose words name it on the menu and in the dialog. */
export const BRANCH_ACTION_COMMANDS: Record<BranchActionKey, CommandLabelRef> = {
  edit: "rename-branch",
  deactivate: { command: "set-branch-status", intent: "deactivate" },
  reactivate: { command: "set-branch-status", intent: "reactivate" },
};

/**
 * Which actions a branch's row offers. An inactive branch has exactly one way
 * back and nothing else: editing a branch nobody may write to is an edit about
 * a decision nobody made.
 */
export function branchActions(branch: BranchListItem): BranchActionKey[] {
  return branch.active ? ["edit", "deactivate"] : ["reactivate"];
}

const BRANCH_ACTION_SUCCESS: Record<BranchDialogAction, string> = {
  deactivate: "deactivated",
  reactivate: "reactivated",
};

type Outcome = { kind: "form" } | { kind: "conflict" } | { kind: "error"; code: string };

/**
 * One branch command, asked for and answered in place. The guard refusals —
 * LAST_BRANCH above all — are answers about this branch that the admin has to
 * read, so they appear in the open dialog rather than as a toast that outlives
 * it.
 */
export function BranchActionDialog({
  branch,
  action,
  client = commandClient,
  onDismiss,
}: {
  branch: BranchListItem;
  action: BranchDialogAction;
  client?: CommandClient;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const invalidateBranches = useInvalidateBranches();

  const [outcome, setOutcome] = useState<Outcome>({ kind: "form" });
  const [submitting, setSubmitting] = useState(false);

  // One intent per dialog, minted on first submit: a retry of the same edit
  // replays the same envelope instead of writing a second audit event.
  const statusIntent = useRef<CommandIntent<SetBranchStatusPayload> | undefined>(
    undefined,
  );

  async function submit() {
    if (submitting) return;
    setSubmitting(true);
    setOutcome({ kind: "form" });

    statusIntent.current ??= createCommandIntent<SetBranchStatusPayload>(
      client,
      "set-branch-status",
      1,
    );
    // No expectedVersion: the target state is absolute ("close this branch"),
    // and the server refuses a flip that would change nothing, so a stale
    // screen is already caught without losing to a concurrent edit.
    const result = await statusIntent.current.submit({
      branchId: branch.id,
      active: action === "reactivate",
    });

    setSubmitting(false);

    if (!result.ok) {
      if (result.code === "VERSION_CONFLICT") setOutcome({ kind: "conflict" });
      else setOutcome({ kind: "error", code: result.code });
      return;
    }

    notifyCommandSuccess("branches", BRANCH_ACTION_SUCCESS[action], result.outcome.warnings, {
      values: { name: branch.name },
    });
    await invalidateBranches();
    onDismiss();
  }

  async function reload() {
    await invalidateBranches();
    onDismiss();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{label(BRANCH_ACTION_COMMANDS[action])}</DialogTitle>
          <DialogDescription>
            {t(`branches.actions.${action}Hint`, { name: branch.name })}
          </DialogDescription>
        </DialogHeader>

        {outcome.kind === "conflict" ? (
          <>
            <div
              role="alert"
              className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning-foreground"
            >
              <p className="font-semibold">{t("branches.actions.conflictTitle")}</p>
              <p className="mt-1">{t("branches.actions.conflictBody")}</p>
            </div>
            <DialogFooter>
              <Button onClick={() => void reload()}>
                {t("branches.actions.reload")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            {outcome.kind === "error" && <ErrorBanner code={outcome.code} />}

            <DialogFooter>
              <Button
                variant="outline"
                className="flex-1 sm:flex-none"
                onClick={onDismiss}
              >
                {t("branches.form.cancel")}
              </Button>
              <Button
                className="flex-1 sm:flex-none"
                variant={action === "deactivate" ? "destructive" : "default"}
                disabled={submitting}
                onClick={() => void submit()}
              >
                {submitting
                  ? label(BRANCH_ACTION_COMMANDS[action], "submitting")
                  : label(BRANCH_ACTION_COMMANDS[action], "submit")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
