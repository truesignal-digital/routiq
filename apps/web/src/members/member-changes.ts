import type { TFunction } from "i18next";
import type { MemberBranchScope, MemberListItem, Role } from "@routiq/contracts";
import { branchScopeNames, type BranchOption } from "./BranchScopeField.js";

export interface MemberEdit {
  displayName: string;
  role: Role;
  branchScope: MemberBranchScope;
}

export function sameScope(a: MemberBranchScope, b: MemberBranchScope): boolean {
  if (a === "ALL" || b === "ALL") return a === b;
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** Only what differs from the member as the row showed them: what the command is sent. */
export function memberChanges(member: MemberListItem, edit: MemberEdit): Partial<MemberEdit> {
  const displayName = edit.displayName.trim();
  return {
    ...(displayName === member.displayName ? {} : { displayName }),
    ...(edit.role === member.role ? {} : { role: edit.role }),
    ...(sameScope(edit.branchScope, member.branchScope) ? {} : { branchScope: edit.branchScope }),
  };
}

interface Wording {
  t: TFunction;
  language: string;
  branches: readonly BranchOption[];
}

/** A scope inside a sentence: "every branch", or the names joined as the language does. */
export function scopeInWords(scope: MemberBranchScope, { t, language, branches }: Wording): string {
  return scope === "ALL"
    ? t("users.changes.everyBranch")
    : new Intl.ListFormat(language, { type: "conjunction" }).format(
        branchScopeNames(scope, branches, t("users.changes.closedBranch")),
      );
}

/** The same changes as sentences. One branch for another is a move; anything else says before and after. */
export function memberChangeLines(
  member: MemberListItem,
  edit: MemberEdit,
  wording: Wording,
): string[] {
  const { t } = wording;
  const { displayName, role, branchScope } = memberChanges(member, edit);
  const name = member.displayName;
  const lines: string[] = [];
  if (displayName !== undefined && displayName !== "") {
    lines.push(t("users.changes.name", { from: name, to: displayName }));
  }
  if (role !== undefined) {
    lines.push(t("users.changes.role", { name, from: t(`users.roles.${member.role}`), to: t(`users.roles.${role}`) }));
  }
  if (branchScope !== undefined && branchScope.length > 0) {
    const values = { name, from: scopeInWords(member.branchScope, wording), to: scopeInWords(branchScope, wording) };
    const move =
      member.branchScope !== "ALL" &&
      branchScope !== "ALL" &&
      member.branchScope.length === 1 &&
      branchScope.length === 1;
    lines.push(t(move ? "users.changes.move" : "users.changes.branches", values));
  }
  return lines;
}
