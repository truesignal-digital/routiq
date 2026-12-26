import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { MemberListItem, PersonListItem } from "@routiq/contracts";
import { LinkPersonLoginForm, loginChoices, UnlinkPersonLoginForm } from "./PersonLoginForms.js";
import type { MemberActor } from "./permissions.js";
import { useMembers } from "./useMembers.js";

export type PersonLoginAction = "create" | "link" | "relink" | "unlink";

/**
 * The login actions a person's row offers. Only member administrators call
 * this (the screen's role-config seam); the server holds them to the logins
 * they may manage. An inactive person gets no new login.
 */
export function personLoginActions(person: PersonListItem): PersonLoginAction[] {
  if (person.loginPrincipalId !== null) return person.active ? ["relink", "unlink"] : ["unlink"];
  return person.active ? ["create", "link"] : [];
}

/** The workspace's logins by principal id, from the members read the admin may load. */
function useLoginIndex(): ReadonlyMap<string, MemberListItem> {
  const members = useMembers();
  return useMemo(
    () =>
      new Map(
        (members.data?.pages.flatMap((page) => page.items) ?? []).map((member) => [member.principalId, member]),
      ),
    [members.data],
  );
}

/** What a person's row says about signing in, from the row itself, so nothing moves once it shows (#691). */
export function usePersonAccessLabel() {
  const { t } = useTranslation();
  return useCallback(
    ({ login, loginPrincipalId }: Pick<PersonListItem, "login" | "loginPrincipalId">): string => {
      if (loginPrincipalId === null) return t("persons.noLogin");
      if (login === undefined || login === null) return t("persons.hasLogin");
      return login.username ?? login.displayName;
    },
    [t],
  );
}

/** Opens the form for one login action on one person. */
export function PersonLoginActionHost({
  person,
  persons,
  action,
  actor,
  onDone,
  onDismiss,
}: {
  person: PersonListItem;
  /** Everyone, whatever the list is filtered to: a login someone holds is not offered again. */
  persons: readonly PersonListItem[] | undefined;
  action: Exclude<PersonLoginAction, "create">;
  actor: MemberActor | undefined;
  onDone: () => void;
  onDismiss: () => void;
}) {
  const index = useLoginIndex();
  const accessLabel = usePersonAccessLabel();
  const logins = useMemo(() => {
    const taken = new Set(
      (persons ?? []).flatMap((other) =>
        other.id !== person.id && other.loginPrincipalId !== null ? [other.loginPrincipalId] : [],
      ),
    );
    return loginChoices([...index.values()], actor, { current: person.loginPrincipalId, taken });
  }, [index, persons, person, actor]);

  if (action === "unlink") {
    return (
      <UnlinkPersonLoginForm
        person={person}
        loginLabel={accessLabel(person)}
        onDone={onDone}
        onDismiss={onDismiss}
      />
    );
  }
  return <LinkPersonLoginForm person={person} logins={logins} onDone={onDone} onDismiss={onDismiss} />;
}
