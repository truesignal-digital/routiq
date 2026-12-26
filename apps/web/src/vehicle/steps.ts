import {
  BadgeCheck,
  CircleCheck,
  CircleX,
  ClipboardX,
  Eye,
  Hand,
  HandHelping,
  Pencil,
  ReceiptText,
  ShieldAlert,
  ShieldOff,
  ShieldX,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import type { CommandLabelRef } from "../commands/labels.js";
import type { TakeIssuePayload } from "@routiq/contracts";
import { VEHICLE_ACTIONS } from "./actions.js";
import type { OneTapStepKey, StepKey, VehicleActionKey } from "./model.js";

const ACTION_ICONS = Object.fromEntries(
  VEHICLE_ACTIONS.map((action) => [action.key, action.icon]),
) as Record<VehicleActionKey, LucideIcon>;

/** The glyph a step carries in menus, footers and buttons. */
export const STEP_ICONS: Record<StepKey, LucideIcon> = {
  ...ACTION_ICONS,
  "reject-work-order": ShieldX,
  "reject-completion": ClipboardX,
  "report-not-repaired": Undo2,
  "take-issue": Hand,
  "take-over-issue": Hand,
  "let-go-issue": HandHelping,
  "resolve-issue": CircleCheck,
  "dismiss-issue": CircleX,
  "raise-severity": ShieldAlert,
  "lower-severity": ShieldOff,
  "approve-entry": BadgeCheck,
  "reject-entry": CircleX,
  "edit-entry": Pencil,
  "add-cost": ReceiptText,
  "acknowledge-note": Eye,
  "correct-warranty": Pencil,
  "end-warranty": CircleX,
};

/**
 * The command behind each step, whose words name it in the header, the quick
 * bar, the sheet, menus and footers alike. Reviewing an entry only opens it;
 * the approve or reject that follows is its own step.
 */
export const STEP_COMMANDS: Record<Exclude<StepKey, "review-entry">, CommandLabelRef> = {
  "log-fuel": { command: "record-expense", intent: "fuel" },
  "record-expense": "record-expense",
  "attach-evidence": "attach-evidence",
  "record-reading": "record-meter-reading",
  "add-note": "add-note",
  "report-issue": "report-issue",
  "create-work-order": "create-work-order",
  "issue-stock": "issue-stock",
  "approve-work-order": "approve-work-order",
  "complete-work-order": "complete-work-order",
  "approve-completion": "approve-work-order-closure",
  "cancel-work-order": "cancel-work-order",
  release: "release-asset-to-service",
  "start-trip": "record-journey-sheet",
  "change-custodian": { command: "assign-asset", intent: "custodian" },
  "transfer-branch": "assign-asset",
  "add-document": "add-or-renew-document",
  "renew-document": { command: "add-or-renew-document", intent: "renew" },
  "record-revenue": "record-revenue",
  "reverse-entry": "reverse-entry",
  commission: "commission-asset",
  "reject-work-order": "reject-work-order",
  "reject-completion": "reject-work-order-completion",
  "report-not-repaired": "report-repair-not-fixed",
  "take-issue": "take-issue",
  "take-over-issue": { command: "take-issue", intent: "over" },
  "let-go-issue": { command: "take-issue", intent: "letGo" },
  "resolve-issue": "resolve-issue",
  "dismiss-issue": "dismiss-issue",
  "raise-severity": "change-issue-severity",
  "lower-severity": { command: "change-issue-severity", intent: "lower" },
  "approve-entry": "approve-entry",
  "reject-entry": "reject-entry",
  "edit-entry": "update-pending-entry",
  "add-cost": "record-expense",
  "acknowledge-note": "acknowledge-note",
  "add-warranty": "record-warranty",
  "correct-warranty": { command: "record-warranty", intent: "correct" },
  "end-warranty": "end-warranty",
};

/** Steps that refuse or cancel: their buttons take the destructive variant. */
export const DESTRUCTIVE_STEPS: ReadonlySet<StepKey> = new Set([
  "cancel-work-order",
  "reject-work-order",
  "reject-completion",
  "dismiss-issue",
  "lower-severity",
  "reject-entry",
  "reverse-entry",
  "end-warranty",
]);

const ONE_TAP: Record<OneTapStepKey, TakeIssuePayload["action"]> = {
  "take-issue": "TAKE",
  "take-over-issue": "TAKE_OVER",
  "let-go-issue": "LET_GO",
};

/** What a one-tap step does, or nothing when the step opens a form or a record. */
export function oneTapAction(key: StepKey): TakeIssuePayload["action"] | undefined {
  return key in ONE_TAP ? ONE_TAP[key as OneTapStepKey] : undefined;
}
