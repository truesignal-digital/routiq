import { useTranslation } from "react-i18next";
import type { PersonListItem } from "@routiq/contracts";
import { ActiveBadge } from "@/components/active-badge.js";
import { Fact } from "@/components/record-page.js";
import { usePersonAccessLabel } from "./PersonLogin.js";

/** One person, read in the side panel (ADR-0018). Everything typed happens in a dialog. */
export function PersonPanel({
  person,
  branchName,
  showAccess,
}: {
  person: PersonListItem;
  branchName: string;
  /** Only the member administrators read who signs in as whom. */
  showAccess: boolean;
}) {
  const { t } = useTranslation();
  const accessLabel = usePersonAccessLabel();
  return (
    <>
      <div>
        <ActiveBadge active={person.active} label={t(person.active ? "persons.active" : "persons.inactive")} />
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
        <Fact
          label={t("persons.columns.defaultRole")}
          value={person.defaultRole === null ? null : t(`persons.roles.${person.defaultRole}`)}
        />
        <Fact label={t("persons.branchLabel")} value={branchName} />
        <Fact label={t("persons.columns.phone")} value={person.phone} />
        <Fact label={t("persons.columns.personCode")} value={person.personCode} />
        {showAccess && <Fact label={t("persons.columns.login")} value={accessLabel(person)} />}
      </dl>
    </>
  );
}
