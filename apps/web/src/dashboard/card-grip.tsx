import { useRef, useState, type HTMLAttributes } from "react";
import { ArrowDown, ArrowLeftRight, ArrowUp, GripVertical, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DashboardCard } from "@routiq/contracts";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils.js";

export const gripId = (card: DashboardCard) => `dashboard-grip-${card}`;

export interface GripActions {
  /** Undefined where there is nowhere to go. */
  up: (() => void) | undefined;
  down: (() => void) | undefined;
  otherColumn: (() => void) | undefined;
  remove: () => void;
}

const GRIP_BOX = "-my-3 -mr-3 size-11";

/** The handle's place while the arrangement can't be changed: the link beside it stays where it is. */
export const GripRoom = () => <span aria-hidden className={GRIP_BOX} />;

/**
 * Drags the card, and opens the same moves as a menu for who taps it instead.
 * A plain button: the Button primitive keeps Space for itself, and Space picks
 * the card up.
 */
export function Grip({
  card,
  name,
  drag,
  actions,
}: {
  card: DashboardCard;
  name: string;
  /** What dnd-kit hangs on the handle: its ref, its listeners and the id of its instructions. */
  drag: {
    ref: (element: HTMLElement | null) => void;
    listeners: Pick<HTMLAttributes<HTMLElement>, "onTouchStart" | "onKeyDown">;
    describedBy: string | undefined;
  };
  actions: GripActions;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button
        type="button"
        id={gripId(card)}
        ref={(element) => {
          button.current = element;
          drag.ref(element);
        }}
        data-slot="dashboard-grip"
        aria-label={t("dashboard.board.grip", { name })}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-describedby={drag.describedBy}
        {...drag.listeners}
        // Firefox still clicks on the release of a Space whose press was taken.
        onKeyUp={(event) => event.key === " " && event.preventDefault()}
        onClick={() => setOpen(true)}
        className={cn(
          buttonVariants({ variant: "ghost", size: "icon" }),
          GRIP_BOX,
          "cursor-grab touch-manipulation text-muted-foreground select-none [-webkit-touch-callout:none]",
        )}
      >
        <GripVertical aria-hidden />
      </button>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuContent anchor={button} finalFocus={button} align="end" className="min-w-52">
          {actions.up !== undefined && (
            <DropdownMenuItem onClick={actions.up}>
              <ArrowUp aria-hidden />
              {t("dashboard.board.up")}
            </DropdownMenuItem>
          )}
          {actions.down !== undefined && (
            <DropdownMenuItem onClick={actions.down}>
              <ArrowDown aria-hidden />
              {t("dashboard.board.down")}
            </DropdownMenuItem>
          )}
          {actions.otherColumn !== undefined && (
            <DropdownMenuItem onClick={actions.otherColumn}>
              <ArrowLeftRight aria-hidden />
              {t("dashboard.board.otherColumn")}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={actions.remove}>
            <X aria-hidden />
            {t("dashboard.board.remove")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
