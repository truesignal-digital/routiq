import { useTranslation } from "react-i18next";
import { ActionRow, ActionRows } from "./ActionRow.js";
import { useAction } from "./ActionProvider.js";

/**
 * The Action list laid out on a first page, for the roles whose day is a few
 * short entries: they see what they can do without finding the button first.
 */
export function ActionList() {
  const { t } = useTranslation();
  const { choices, open } = useAction();
  if (choices.length === 0) return null;
  return (
    <section data-slot="action-list" className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t("action.title")}</h2>
      <ActionRows label={t("action.title")} className="overflow-hidden rounded-xl border bg-card">
        {choices.map((choice) => (
          <ActionRow
            key={choice.key}
            icon={choice.icon}
            to={"to" in choice.opens ? choice.opens.to : undefined}
            onChoose={"to" in choice.opens ? undefined : () => open(choice.key)}
          >
            {t(choice.labelKey)}
          </ActionRow>
        ))}
      </ActionRows>
    </section>
  );
}
