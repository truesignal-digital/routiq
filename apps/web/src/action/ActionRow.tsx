import type { ReactNode, Ref } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const ROW =
  "flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left text-base outline-none hover:bg-muted focus-visible:bg-muted active:bg-muted";

/** The list the rows sit in, on the Action dialog and on a first page. */
export function ActionRows({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className={cn("divide-y divide-border", className)}>
      {children}
    </ul>
  );
}

/** One sentence to tap. With `to` it goes to that page, otherwise it runs `onChoose`. */
export function ActionRow({
  icon: Icon,
  to,
  onChoose,
  ref,
  children,
}: {
  icon?: LucideIcon | undefined;
  to?: string | undefined;
  onChoose?: (() => void) | undefined;
  ref?: Ref<HTMLButtonElement> | undefined;
  children: ReactNode;
}) {
  const content = (
    <>
      {Icon !== undefined && <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />}
      <span className="min-w-0 flex-1">{children}</span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </>
  );
  return (
    <li>
      {to === undefined ? (
        <button ref={ref} type="button" className={ROW} onClick={onChoose}>
          {content}
        </button>
      ) : (
        <Link to={to} className={ROW} onClick={onChoose}>
          {content}
        </Link>
      )}
    </li>
  );
}
