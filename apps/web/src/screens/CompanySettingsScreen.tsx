import { Link } from "@tanstack/react-router";
import { FileUp, Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { PermissionDenied } from "@/components/permission-denied.js";
import { buttonVariants } from "@/components/ui/button";
import { useMeContext } from "@/auth/me.js";
import { ApprovalSettings } from "@/settings/ApprovalSettings.js";
import { canManageCompanySettings } from "@/settings/permissions.js";

/** Company → Company settings: rules for everyone in the company, set by the Director and Administrators (#354, #669, #711). */
export function CompanySettingsScreen() {
  const { t } = useTranslation();
  const me = useMeContext();

  if (me === undefined) return null;
  if (!canManageCompanySettings(me.role)) {
    return (
      <PermissionDenied
        title={t("settings.title")}
        icon={<Settings className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title={t("settings.title")}
        actions={
          <Link to="/more/import" className={buttonVariants({ variant: "outline" })}>
            <FileUp className="size-4" aria-hidden />
            {t("imports.title")}
          </Link>
        }
      />
      <div className="mt-6">
        <ApprovalSettings />
      </div>
    </PageContainer>
  );
}
