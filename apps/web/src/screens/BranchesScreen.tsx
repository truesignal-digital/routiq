import { Building2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { BranchesList } from "@/branches/BranchesList.js";
import { canAdministerBranches } from "@/branches/permissions.js";
import { PermissionDenied } from "@/components/permission-denied.js";

/**
 * The Branches tab of Company settings, which draws the title and the "Add a
 * branch" button. Direction only, matching `/v1/branches` and the commands behind it.
 */
export function BranchesScreen() {
  const { t } = useTranslation();
  const me = useMeContext();

  // The tab is never offered to anyone else; an old link still gets the reason
  // rather than an empty table or a raw 403.
  if (me !== undefined && !canAdministerBranches(me.role)) {
    return (
      <PermissionDenied
        title={t("branches.title")}
        icon={<Building2 className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }
  return <BranchesList />;
}
