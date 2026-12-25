import { Navigate } from "@tanstack/react-router";
import { UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { SettingsListSkeleton } from "@/components/page-skeletons.js";
import { PermissionDenied } from "@/components/permission-denied.js";
import { PEOPLE_TAB_PATH, visiblePeopleTabs } from "@/members/peopleTabs.js";

/** The People row's address: the first tab this viewer may use. */
export function PeopleScreen() {
  const { t } = useTranslation();
  const me = useMeContext();
  if (me === undefined) return <SettingsListSkeleton />;
  const [first] = visiblePeopleTabs(me.role, me.enabledModules);
  if (first === undefined) {
    return (
      <PermissionDenied
        title={t("persons.title")}
        icon={<UserRound className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }
  return <Navigate to={PEOPLE_TAB_PATH[first]} replace />;
}
