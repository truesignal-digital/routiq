import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { ModulePage } from "@/components/module-page.js";
import { PEOPLE_TAB_PATH, visiblePeopleTabs, type PeopleTab } from "./peopleTabs.js";

/** The People page around one of its tabs: the company's staff, and who can open the app (ADR-0010). */
export function PeoplePage({ active, action, children }: { active: PeopleTab; action?: ReactNode; children: ReactNode }) {
  const { t } = useTranslation();
  const me = useMeContext();
  return (
    <ModulePage
      title={t("persons.title")}
      action={action}
      active={active}
      tabsLabel={t("persons.tabs.label")}
      tabs={visiblePeopleTabs(me?.role, me?.enabledModules).map((key) => ({
        key,
        label: t(`persons.tabs.${key}`),
        to: PEOPLE_TAB_PATH[key],
      }))}
    >
      {children}
    </ModulePage>
  );
}
