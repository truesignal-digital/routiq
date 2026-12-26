import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { TakeIssuePayload } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { commandClient, type CommandClient } from "../commands/instance.js";
import { createCommandIntent, type CommandIntent } from "../commands/intent.js";
import { notifyCommandError, notifyCommandSuccess } from "../lib/notify.js";

export type TakeIssueAction = TakeIssuePayload["action"];

const SAID: Record<TakeIssueAction, string> = {
  TAKE: "issueTaken",
  TAKE_OVER: "issueTakenOver",
  LET_GO: "issueLetGo",
};

/**
 * "I'm on it" in one tap: no form, no question. A refusal (a colleague was
 * faster) is said at once and the lists are read again, so the row shows who.
 */
export function useTakeIssue(client: CommandClient = commandClient) {
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const intents = useRef(new Map<string, CommandIntent<TakeIssuePayload>>());
  const [busy, setBusy] = useState<string>();

  async function take(issue: { id: string; rowVersion: number; assetId: string }, action: TakeIssueAction): Promise<boolean> {
    if (busy !== undefined) return false;
    setBusy(issue.id);
    const key = `${issue.id}:${action}:${issue.rowVersion}`;
    const intent = intents.current.get(key) ?? createCommandIntent<TakeIssuePayload>(client, "take-issue", 1);
    intents.current.set(key, intent);
    const result = await intent.submit(
      { issueId: issue.id, action },
      action === "TAKE_OVER" ? { expectedVersion: issue.rowVersion } : {},
    );
    if (result.ok) notifyCommandSuccess("maintenance", SAID[action], result.outcome.warnings);
    else notifyCommandError("maintenance", result.code);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "maintenance"] }),
      queryClient.invalidateQueries({ queryKey: ["ws", session?.workspaceSlug, "asset", issue.assetId] }),
    ]);
    setBusy(undefined);
    return result.ok;
  }

  return { take, busy };
}
