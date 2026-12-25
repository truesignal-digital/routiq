import { Link } from "@tanstack/react-router";
import type { TodoRow } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { ToDoList, TO_DO_LIMIT } from "@/components/overview/to-do-list.js";
import { ErrorState } from "@/components/page";
import { todoItem } from "@/dashboard/attention-words.js";
import { useTodo } from "@/dashboard/useFleetAttention.js";
import { useIsMobile } from "@/hooks/use-mobile";
import { CARD_LINK, MoneyCard } from "./money-page.js";

const PHONE_LIMIT = 3;

/** What waits, most urgent first: five rows on a computer, three on a phone, every one on its own page. */
export function ToDoCard({
  only,
  whole = false,
  hideEmpty = false,
}: {
  only?: readonly TodoRow["code"][];
  whole?: boolean;
  /** On a page about something else, nothing to do takes no room. */
  hideEmpty?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const phone = useIsMobile();
  const todo = useTodo();
  const limit = whole ? Number.POSITIVE_INFINITY : phone ? PHONE_LIMIT : TO_DO_LIMIT;
  const rows = (todo.data?.rows ?? []).filter((row) => only === undefined || only.includes(row.code));
  // The number on the link is what its page lists: everything, also from the card that shows only money.
  const count = todo.data?.totalCount ?? 0;
  const more = (only === undefined ? count : rows.length) > limit;
  if (hideEmpty && rows.length === 0 && !todo.isError) return null;
  return (
    <MoneyCard
      slot="money-todo"
      // Its own page already has it as its title.
      title={whole ? undefined : t("dashboard.todo.title")}
      ready={todo.data !== undefined || todo.isError}
      action={
        more ? (
          <Link to="/to-do" className={CARD_LINK}>
            {t("dashboard.todo.seeAll", { count })}
          </Link>
        ) : null
      }
    >
      {todo.isError ? (
        <ErrorState
          message={t("dashboard.todo.loadFailed")}
          retryLabel={t("home.retry")}
          onRetry={() => void todo.refetch()}
        />
      ) : (
        <>
          <ToDoList
            items={rows.map((row) => todoItem(row, t, i18n.resolvedLanguage))}
            empty={t("dashboard.todo.empty")}
            limit={limit}
            actionBelowOnPhone
          />
          {whole && count > rows.length && (
            <p data-slot="dashboard-todo-more" className="pt-3 text-xs text-muted-foreground">
              {t("dashboard.todo.more", { shown: rows.length, count })}
            </p>
          )}
        </>
      )}
    </MoneyCard>
  );
}
