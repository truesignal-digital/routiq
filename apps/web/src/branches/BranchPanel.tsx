import { useTranslation } from "react-i18next";
import type { BranchListItem } from "@routiq/contracts";
import { ActiveBadge } from "@/components/active-badge.js";
import { Fact } from "@/components/record-page.js";
import { BranchCode } from "./BranchCode.js";

/** One branch, read in the side panel (ADR-0018). Everything typed happens in a dialog. */
export function BranchPanel({ branch }: { branch: BranchListItem }) {
  const { t } = useTranslation();
  return (
    <>
      <div>
        <ActiveBadge active={branch.active} label={t(branch.active ? "branches.status.active" : "branches.status.inactive")} />
        {!branch.active && <p className="mt-2 text-sm text-muted-foreground">{t("branches.panel.inactive")}</p>}
      </div>
      <BranchCode code={branch.code} />
      <dl>
        <Fact label={t("branches.columns.timezone")} value={branch.timezone} />
      </dl>
    </>
  );
}
