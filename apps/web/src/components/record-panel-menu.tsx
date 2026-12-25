import type { LucideIcon } from "lucide-react";
import { MoreHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface RecordPanelMenuItem {
  key: string;
  label: string;
  icon?: LucideIcon | undefined;
  destructive?: boolean | undefined;
  onSelect: () => void;
}

/**
 * The "…" at the end of a record panel's footer. What undoes or drops the
 * record waits here: it is rarely wanted, and never the next step.
 */
export function RecordPanelMenu({ items }: { items: readonly RecordPanelMenuItem[] }) {
  const { t } = useTranslation();
  if (items.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t("dataTable.listActions")}
            className="ml-auto size-11 shrink-0 desktop:size-9"
          />
        }
      >
        <MoreHorizontal aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        {items.map(({ key, label, icon: Icon, destructive, onSelect }) => (
          <DropdownMenuItem
            key={key}
            {...(destructive === true ? { variant: "destructive" as const } : {})}
            onClick={onSelect}
          >
            {Icon !== undefined && <Icon aria-hidden />}
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
