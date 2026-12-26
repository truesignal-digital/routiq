import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ToDoItem {
  key: string;
  icon?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  /** One button per row: the page where the work is done. Left out when the viewer cannot open that page. */
  action?: { label: string; to: string; search?: Record<string, string | undefined> };
  /** Someone else has to act: listed after the reader's own rows, under its own heading. */
  forOthers?: boolean;
}

/** At most five rows: past that a list stops being "what needs me". */
export const TO_DO_LIMIT = 5;

/**
 * What needs me? (dashboards.html, ToDo): the caller ranks the rows; the list
 * keeps the first five, each with its one button. A To do tab passes no limit
 * and lists every row. Rows that wait for other people come after the reader's
 * own; headings part the two only when both are there. Nothing waiting is said
 * in words, never left blank.
 */
export function ToDoList({
  items,
  empty,
  limit = TO_DO_LIMIT,
  actionBelowOnPhone = false,
}: {
  items: readonly ToDoItem[];
  empty: ReactNode;
  limit?: number;
  /** For rows of several lines: on a phone the text takes the width and the button goes under it. */
  actionBelowOnPhone?: boolean;
}) {
  const { t } = useTranslation();
  if (items.length === 0) {
    return <p className="py-2 text-sm text-muted-foreground">{empty}</p>;
  }
  const own = items.filter((item) => item.forOthers !== true).slice(0, limit);
  const others = items.filter((item) => item.forOthers === true).slice(0, limit - own.length);
  const rows = { actionBelowOnPhone };
  if (own.length === 0 || others.length === 0) return <Rows items={[...own, ...others]} {...rows} />;
  return (
    <div className="flex flex-col gap-4">
      <Group title={t("dashboard.todo.forYou")}>
        <Rows items={own} {...rows} />
      </Group>
      <Group title={t("dashboard.todo.forOthers")}>
        <Rows items={others} {...rows} />
      </Group>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section data-slot="to-do-group">
      <h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Rows({ items, actionBelowOnPhone }: { items: readonly ToDoItem[]; actionBelowOnPhone: boolean }) {
  return (
    <ul data-slot="to-do-list" className="flex flex-col">
      {items.map((item) => (
        <li
          key={item.key}
          data-slot="to-do-row"
          className="flex flex-wrap items-center gap-3 border-b py-3 last:border-b-0 sm:flex-nowrap"
        >
          {item.icon !== undefined && <span className="text-muted-foreground">{item.icon}</span>}
          <div className={cn("min-w-0 flex-1", actionBelowOnPhone && "max-sm:basis-[calc(100%-2rem)]")}>
            <p className="text-sm font-semibold">{item.title}</p>
            {item.detail !== undefined && <p className="text-xs text-muted-foreground">{item.detail}</p>}
          </div>
          {item.action !== undefined && (
            <Link
              to={item.action.to}
              {...(item.action.search === undefined ? {} : { search: item.action.search })}
              className={cn(buttonVariants({ variant: "outline", size: "desktop-sm" }), actionBelowOnPhone && "max-sm:ml-7")}
            >
              {item.action.label}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}
