import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ToDoItem {
  key: string;
  icon?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  /** One button per row: the page where the work is done. Left out when the viewer cannot open that page. */
  action?: { label: string; to: string; search?: Record<string, string | undefined> };
}

/** At most five rows: past that a list stops being "what needs me". */
export const TO_DO_LIMIT = 5;

/**
 * What needs me? (dashboards.html, ToDo): the caller ranks the rows; the list
 * keeps the first five, each with its one button. A To do tab passes no limit
 * and lists every row. Nothing waiting is said in words, never left blank.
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
  if (items.length === 0) {
    return <p className="py-2 text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <ul data-slot="to-do-list" className="flex flex-col">
      {items.slice(0, limit).map((item) => (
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
