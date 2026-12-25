import { KeyRound, Pencil, ShieldAlert, UserMinus, UserRoundCheck, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { MemberListItem } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { Fact } from "@/components/record-page.js";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format.js";
import { useBranchScopeLabel, type BranchOption } from "./BranchScopeField.js";
import { MEMBER_ACTION_COMMANDS, memberActions, type MemberActionKey } from "./MemberActionDialog.js";
import { MemberStatusBadge } from "./MemberStatusBadge.js";
import type { MemberActor } from "./permissions.js";

export const MEMBER_ACTION_ICONS: Record<MemberActionKey, LucideIcon> = {
  edit: Pencil,
  pin: KeyRound,
  deactivate: UserMinus,
  reactivate: UserRoundCheck,
};

/** Why this viewer finds no action on the member, in the rules' own order (ADR-0009). */
function readOnlyReason(member: MemberListItem, actor: MemberActor | undefined): "director" | "self" | "outside" {
  if (member.role === "DIRECTOR") return "director";
  return member.principalId === actor?.principalId ? "self" : "outside";
}

/** One user, read in the side panel (ADR-0018). Everything typed happens in a dialog. */
export function MemberPanel({
  member,
  branches,
  actor,
}: {
  member: MemberListItem;
  /** Undefined until they load. */
  branches: readonly BranchOption[] | undefined;
  actor: MemberActor | undefined;
}) {
  const { t } = useTranslation();
  const scopeLabel = useBranchScopeLabel(branches);
  const waits = member.status === "LOCKED" || member.status === "PIN_PENDING";
  return (
    <>
      <div className="flex flex-col items-start gap-1.5">
        <MemberStatusBadge status={member.status} />
        {waits && <p className="text-muted-foreground">{t(`users.panel.${member.status}`)}</p>}
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
        <Fact label={t("users.columns.role")} value={t(`users.roles.${member.role}`)} />
        <Fact label={t("users.columns.username")} value={member.username} />
        <Fact label={t("users.columns.branchScope")} value={scopeLabel(member.branchScope)} />
        <Fact label={t("users.panel.addedOn")} value={formatDate(member.createdAt)} />
      </dl>
      {memberActions(member, actor).length === 0 && (
        <p className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2.5 text-muted-foreground">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {t(`users.panel.readOnly.${readOnlyReason(member, actor)}`)}
        </p>
      )}
    </>
  );
}

/** The panel's buttons: the likely one filled, then the PIN. Deactivating stays in the row's menu. */
export function MemberPanelActions({
  member,
  actor,
  onAction,
}: {
  member: MemberListItem;
  actor: MemberActor | undefined;
  onAction: (action: MemberActionKey) => void;
}) {
  const label = useCommandLabel();
  return memberActions(member, actor)
    .filter((action) => action !== "deactivate")
    .map((action, index) => {
      const Icon = MEMBER_ACTION_ICONS[action];
      return (
        <Button
          key={action}
          type="button"
          variant={index === 0 ? "default" : "outline"}
          className="min-h-11"
          onClick={() => onAction(action)}
        >
          <Icon aria-hidden />
          {label(MEMBER_ACTION_COMMANDS[action])}
        </Button>
      );
    });
}
