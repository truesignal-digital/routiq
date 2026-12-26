import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { MemberBranchScope } from "@routiq/contracts";
import { useKitField, FieldFrame } from "@/components/form/field.js";
import { kitField } from "@/components/form/form-layout.js";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

export interface BranchOption {
  id: string;
  name: string;
}

interface BranchScopeProps {
  branches: readonly BranchOption[];
  value: MemberBranchScope;
  onChange: (value: MemberBranchScope) => void;
  /** False for an actor who does not hold every branch: they cannot give "all branches". */
  allowAll?: boolean;
}

/**
 * Branch scope as the membership stores it: every branch, or an explicit list.
 * The two are one control rather than two fields because they are one answer —
 * unticking "all branches" has to leave the admin somewhere to say which ones.
 *
 * Ids, not codes: the member commands take ids (the screen already holds the
 * branch list it rendered), unlike provisioning which names branches it is
 * about to create.
 */
function BranchScopeOptions({ branches, value, onChange, allowAll = true }: BranchScopeProps) {
  const { t } = useTranslation();
  const selected = value === "ALL" ? [] : value;

  function toggleBranch(branchId: string, checked: boolean) {
    // An empty pick is allowed while editing; the form holds submit until a
    // scope is chosen (`isBranchScopeChosen`). Never widen it here (#722).
    onChange(checked ? [...selected, branchId] : selected.filter((id) => id !== branchId));
  }

  const row = "flex min-h-11 cursor-pointer items-center gap-3 px-3 text-sm font-normal";
  return (
    <>
      <div className="divide-y divide-input overflow-hidden rounded-lg border border-input">
        {allowAll && (
          <Label className={row}>
            <Checkbox checked={value === "ALL"} onCheckedChange={(checked) => onChange(checked ? "ALL" : [])} />
            {t("users.form.allBranches")}
          </Label>
        )}
        {value !== "ALL" &&
          branches.map((branch) => (
            <Label key={branch.id} className={row}>
              <Checkbox
                checked={selected.includes(branch.id)}
                onCheckedChange={(checked) => toggleBranch(branch.id, checked)}
              />
              {branch.name}
            </Label>
          ))}
      </div>
      {!isBranchScopeChosen(value) && (
        <p className="text-sm text-destructive">{t("users.form.branchScopeEmpty")}</p>
      )}
    </>
  );
}

/** The scope on its own, for a dialog that keeps it outside its form values. */
export function BranchScopeField(props: BranchScopeProps) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">{t("users.form.branchScope")}</legend>
      <BranchScopeOptions {...props} />
    </fieldset>
  );
}

/** The scope as a field of a `FormLayout`. */
export const BranchScopeChoice = kitField(function BranchScopeChoice({
  name,
  label,
  branches,
  allowAll,
}: { name: string; label: string } & Pick<BranchScopeProps, "branches" | "allowAll">) {
  const { field, frame } = useKitField(name, undefined);
  return (
    <FieldFrame label={label} frame={frame} group>
      <BranchScopeOptions
        branches={branches}
        value={field.value as MemberBranchScope}
        onChange={field.onChange}
        {...(allowAll === undefined ? {} : { allowAll })}
      />
    </FieldFrame>
  );
}, "choice");

/** The command needs every branch or at least one (`memberBranchScope`). */
export function isBranchScopeChosen(scope: MemberBranchScope): boolean {
  return scope === "ALL" || scope.length > 0;
}

/**
 * A scope's branches by name. The reference lists open branches only, so an id
 * it does not hold is a closed branch the member still has: it reads
 * `closedLabel`, never the id.
 */
export function branchScopeNames(
  scope: readonly string[],
  branches: readonly BranchOption[],
  closedLabel: string,
): string[] {
  return [...new Set(scope.map((id) => branches.find((branch) => branch.id === id)?.name ?? closedLabel))];
}

/** What a member's scope reads as: every branch, or their names; "…" until the names load. */
export function useBranchScopeLabel(branches: readonly BranchOption[] | undefined) {
  const { t } = useTranslation();
  return useCallback(
    (scope: MemberBranchScope): string => {
      if (scope === "ALL") return t("users.form.allBranches");
      if (branches === undefined) return "…";
      return branchScopeNames(scope, branches, t("users.form.closedBranch")).join(", ");
    },
    [t, branches],
  );
}
