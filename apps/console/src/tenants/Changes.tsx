import type { ConsoleChange } from "@routiq/contracts/console";
import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { formatDateTime } from "../lib/format";
import { Loading, MoreOf, ReadFailed, Section } from "./parts";

type ChangeList = UseInfiniteQueryResult<InfiniteData<{ items: ConsoleChange[] }>>;

export function Changes({ list }: { list: ChangeList }) {
  const { t } = useTranslation();
  const items = list.data?.pages.flatMap((page) => page.items);
  return (
    <Section title={t("company.changes.title")} lead={t("company.changes.lead")}>
      {items === undefined ? (
        list.isError ? (
          <ReadFailed error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
        ) : (
          <Loading rows={3} />
        )
      ) : (
        <>
          {items.length === 0 ? (
            <p className="text-muted-foreground">{t("company.changes.empty")}</p>
          ) : (
            <ol className="divide-y">
              {items.map((item) => (
                <Change key={item.commandId} item={item} />
              ))}
            </ol>
          )}
          <MoreOf list={list} label={t("company.changes.more")} />
        </>
      )}
    </Section>
  );
}

function Change({ item }: { item: ConsoleChange }) {
  const { t, i18n } = useTranslation();
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <p className="font-medium">{changeText(t, item.change)}</p>
      <p className="mt-0.5 break-words">{item.reason ?? t("company.changes.noReason")}</p>
      <p className="mt-0.5 text-muted-foreground tabular-nums">
        {t("company.changes.byAt", {
          by: item.by ?? t("company.changes.commandLine"),
          date: formatDateTime(item.occurredAt, i18n.language),
        })}
      </p>
    </li>
  );
}

function changeText(t: TFunction, change: ConsoleChange["change"]): string {
  if (change.kind === "module") {
    const module = t(`modules.${change.code}.name`);
    return change.enabled ? t("company.changes.moduleOn", { module }) : t("company.changes.moduleOff", { module });
  }
  const type = t(`types.${change.code}`);
  return change.enabled ? t("company.changes.typeAdded", { type }) : t("company.changes.typeRemoved", { type });
}
